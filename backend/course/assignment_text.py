"""One assignment file's text: a PDF transcribed to Markdown with Gemini, other types converted by code, run per file
with auto retry. See docs/PIPELINE.md#file-transcription."""

import asyncio
import codecs
import logging
import tempfile
from pathlib import Path

from pipeline import material_files
from pipeline.extract_text import extract_text
from pipeline.material_types import file_ext, gemini_mime
from pipeline.summarize import transcribe_assignment_file
from services import db_client, notices
from services.errors import CONDITION_CODES, CodedError, own_fields
from services.job_engine import JobEngine, error_record, now_iso

log = logging.getLogger("assignment_text")

KIND = "assignment_file"
STEP = "transcribe"
OPERATION = "assignment_file_text"
_NOTICE_SCOPE = "pipeline"  # the scope GET /status returns notices for
_NOT_THERE = ("file_not_found", "lecture_not_found")
_IMAGES = {"png", "jpg", "jpeg", "webp", "heic", "heif"}
_EXTRACTED = {"docx", "pptx", "xlsx"}


def skey(course: str, assignment: str, file: str) -> str:
    return f"{course}||{assignment}||{KIND}||{file}"


def request(course: str, assignment: str, file: str, *, force: bool) -> str | None:
    """Handle a transcribe request: `skipped`, `done` (a non-PDF converted by code) or None (a PDF needing a Gemini run).
    Raises `lecture_not_found` / `file_not_found`. Blocking."""

    entry = db_client.get_assignment(course, assignment)
    found = next((f for f in entry.get("files") or [] if f["name"] == file), None)
    if found is None:
        raise db_client.DbClientError(
            f"{file} is not in assignment {assignment}",
            "file_not_found",
            file=file,
        )
    ext = file_ext(file)
    if not found.get("attach", True) or not gemini_mime(file) or ext in _IMAGES:
        return "skipped"
    if found.get("text_mtime") is not None and not force:
        return "skipped"
    if ext == "pdf":
        return None
    _convert(course, assignment, file, ext)
    return "done"


def _decode(data: bytes) -> str:
    """UTF-16 by its BOM, else strict UTF-8 (BOM dropped), else Windows Hebrew cp1255."""

    if data.startswith((codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE)):
        return data.decode("utf-16")
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        return data.decode("cp1255", errors="replace")


def _convert(course: str, assignment: str, file: str, ext: str) -> None:
    """Store a non-PDF's text made by code; a failure lands in the per-file error store."""

    key = skey(course, assignment, file)
    try:
        data = db_client.get_assignment_file_bytes(course, assignment, file)
        if ext in _EXTRACTED:
            with tempfile.TemporaryDirectory() as tmp:
                path = Path(tmp) / file
                path.write_bytes(data)
                text = extract_text(path, ext)
        else:
            text = _decode(data)
        if not text.strip():
            raise CodedError(
                f"{file} is empty or unreadable", "file_text_unreadable", file=file
            )
        db_client.put_assignment_file_text(course, assignment, file, text)
    except Exception as e:
        if getattr(e, "code", None) in _NOT_THERE:
            raise
        if not isinstance(e, CodedError):
            e = CodedError(
                f"{file} is empty or unreadable: {e}", "file_text_unreadable", file=file
            )
        engine.errors[key] = _error_record(course, assignment, file, e)
    else:
        engine.errors.pop(key, None)
    db_client.notify("runner", "tree")


def try_start(course: str, assignment: str, file: str, *, retry: bool = False) -> str:
    """Fire-and-forget one transcription unless that file's is already running. A manual or
    new-file trigger supersedes the file's waiting auto retry and its old error."""

    entry = {
        "course": course,
        "lecture": assignment,
        "kind": KIND,
        "file": file,
        "step": STEP,
        "operation": OPERATION,
        "size": None,
        "started_at": now_iso(),
    }
    if not engine.begin(skey(course, assignment, file), entry, retry=retry):
        return "busy"
    engine.spawn(_run(course, assignment, file))
    return "started"


def _replay(entry: dict) -> bool:
    return (
        try_start(entry["course"], entry["assignment"], entry["file"], retry=True)
        == "started"
    )


engine = JobEngine(_replay)


async def _run(course: str, assignment: str, file: str) -> None:
    key = skey(course, assignment, file)
    try:
        await asyncio.to_thread(_transcribe, course, assignment, file, engine.live[key])
        engine.attempts.pop(key, None)
    except Exception as e:
        if getattr(e, "code", None) in _NOT_THERE:
            log.info(
                "%s/%s/%s: gone before it was transcribed", course, assignment, file
            )
            engine.attempts.pop(key, None)
        else:
            engine.errors[key] = _error_record(course, assignment, file, e)
            engine.schedule_retry(key, course=course, assignment=assignment, file=file)
    finally:
        engine.finish(key)


def _error_record(course: str, assignment: str, file: str, e: Exception) -> dict:
    fields = own_fields(e)
    if fields is None:
        log.error(
            "%s/%s/%s: transcription failed", course, assignment, file, exc_info=e
        )
        fields = ("unknown_error", {})
    elif fields[0] in CONDITION_CODES or fields[0] == "empty_file":
        log.warning("%s/%s/%s: transcription failed: %s", course, assignment, file, e)
    else:
        log.error("%s/%s/%s: transcription failed: %s", course, assignment, file, e)
    code, params = fields
    return error_record(
        STEP,
        str(e),
        code=code,
        params=params,
        course=course,
        lecture=assignment,
        kind=KIND,
        file=file,
    )


def _transcribe(course: str, assignment: str, file: str, record: dict) -> None:
    """Blocking body: prepare the file as the assignment docs do, transcribe it, store the text."""

    entry = db_client.get_assignment(course, assignment)
    found = next((f for f in entry.get("files") or [] if f["name"] == file), None)
    if found is None or not found.get("attach", True):
        return
    material_files.check_sizes([found])
    data = db_client.get_assignment_file_bytes(course, assignment, file)
    text, failure = "", None
    try:
        text = _read_text(course, assignment, file, found, data, record)
    except Exception as e:
        failure = e
    # Replaced under the same name meanwhile: its own trigger answered `busy`, so this run reads it.
    if _was_replaced(course, assignment, file, data):
        return _transcribe(course, assignment, file, record)
    if failure is not None:
        raise failure
    db_client.put_assignment_file_text(course, assignment, file, text)


def _was_replaced(course: str, assignment: str, file: str, data: bytes) -> bool:
    """A check that fails answers False, so it never costs the run its result; a gone file still raises."""

    try:
        return db_client.get_assignment_file_bytes(course, assignment, file) != data
    except Exception as e:
        if getattr(e, "code", None) in _NOT_THERE:
            raise
        log.warning(
            "%s/%s/%s: could not check for a replaced file: %s",
            course,
            assignment,
            file,
            e,
        )
        return False


def _read_text(
    course: str, assignment: str, file: str, found: dict, data: bytes, record: dict
) -> str:
    """Gemini's Markdown for one PDF's bytes; raises when the file or the answer is empty."""

    with tempfile.TemporaryDirectory() as tmp:
        path = material_files.prepare_material(
            Path(tmp),
            file,
            data,
            f"{course}/{assignment} (assignment)",
            material_files.display_name(found),
        )
        if path is None:
            raise CodedError(
                f"{file} is empty or unreadable", "file_text_unreadable", file=file
            )
        record["size"] = path.stat().st_size
        with notices.record_fallbacks(
            _NOTICE_SCOPE, course=course, lecture=assignment, kind=KIND
        ):
            text = transcribe_assignment_file(path, gemini_mime(path.name))
    if not text.strip():
        raise CodedError("Gemini returned no text", "empty_file", file=file)
    return text
