"""One assignment file's text: a PDF transcribed to Markdown with Gemini, other types converted by code, run per file with its own in-flight/error
store and auto retry. See docs/PIPELINE.md#file-transcription."""

import asyncio
import codecs
import logging
import tempfile
from datetime import datetime, timezone
from pathlib import Path

from pipeline.extract_text import extract_text
from pipeline.material_types import file_ext, gemini_mime
from pipeline.summarize import transcribe_assignment_file
from services import auto_retry, db_client, notices
from services.errors import CONDITION_CODES, CodedError, own_fields

log = logging.getLogger("assignment_text")

KIND = "assignment_file"
STEP = "transcribe"
OPERATION = "assignment_file_text"
_NOTICE_SCOPE = "pipeline"  # the scope GET /status returns notices for
_NOT_THERE = ("file_not_found", "lecture_not_found")
_IMAGES = {"png", "jpg", "jpeg", "webp", "heic", "heif"}
_EXTRACTED = {"docx", "pptx", "xlsx"}

_in_flight: dict[str, dict] = {}
_errors: dict[str, dict] = {}
_retries: dict[str, dict] = {}  # key → {course, assignment, file, attempt, handle}
_attempts: dict[str, int] = {}
_tasks: set[asyncio.Task] = set()


def skey(course: str, assignment: str, file: str) -> str:
    return f"{course}||{assignment}||{KIND}||{file}"


def in_flight() -> list[dict]:
    return [dict(r) for r in _in_flight.values()]


def errors() -> dict[str, dict]:
    return dict(_errors)


def prune_errors(before: dict[str, dict], live: set[tuple[str, str, str]]) -> bool:
    """Drop the errors in `before` whose (course, assignment, file) left the tree; True iff one went."""

    removed = False
    for key, record in before.items():
        gone = (record["course"], record["lecture"], record["file"]) not in live
        if gone and key not in _in_flight and _errors.get(key) is record:
            _drop_retry(key)
            del _errors[key]
            removed = True
    return removed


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
        _errors[key] = _error_record(course, assignment, file, e)
    else:
        _errors.pop(key, None)
    db_client.notify("runner", "tree")


def try_start(course: str, assignment: str, file: str) -> str:
    """Fire-and-forget one transcription unless that file's is already running. A manual or
    new-file trigger supersedes the file's waiting auto retry and its old error."""

    key = skey(course, assignment, file)
    if key in _in_flight:
        return "busy"
    _drop_retry(key)
    _errors.pop(key, None)
    _in_flight[key] = {
        "course": course,
        "lecture": assignment,
        "kind": KIND,
        "file": file,
        "step": STEP,
        "operation": OPERATION,
        "size": None,
        "started_at": datetime.now(timezone.utc).isoformat(),
    }
    db_client.notify("runner")
    _spawn(_run(course, assignment, file))
    return "started"


def _spawn(coro) -> None:
    task = asyncio.create_task(coro)
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)


async def _run(course: str, assignment: str, file: str) -> None:
    key = skey(course, assignment, file)
    try:
        await asyncio.to_thread(_transcribe, course, assignment, file, _in_flight[key])
        _attempts.pop(key, None)
    except Exception as e:
        if getattr(e, "code", None) in _NOT_THERE:
            log.info(
                "%s/%s/%s: gone before it was transcribed", course, assignment, file
            )
            _attempts.pop(key, None)
        else:
            _errors[key] = _error_record(course, assignment, file, e)
            _schedule_retry(course, assignment, file)
    finally:
        _in_flight.pop(key, None)
        db_client.notify("runner", "tree")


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
    return {
        "course": course,
        "lecture": assignment,
        "kind": KIND,
        "file": file,
        "step": STEP,
        "message": str(e),
        "code": code,
        "params": params,
        "provider": "gemini" if code == "gemini_quota_exhausted" else None,
        "blocked": False,
    }


def _transcribe(course: str, assignment: str, file: str, record: dict) -> None:
    """Blocking body: prepare the file as the assignment docs do, transcribe it, store the text."""

    from pipeline import (
        runner,
    )  # the material helpers live there, which imports this module

    entry = db_client.get_assignment(course, assignment)
    found = next((f for f in entry.get("files") or [] if f["name"] == file), None)
    if found is None or not found.get("attach", True):
        return
    runner._check_sizes([found])
    data = db_client.get_assignment_file_bytes(course, assignment, file)
    text, failure = "", None
    try:
        text = _read_text(course, assignment, file, found, data, record)
    except Exception as e:
        failure = e
    # Replaced under the same name meanwhile: its own trigger answered `busy`, so this run reads it.
    if db_client.get_assignment_file_bytes(course, assignment, file) != data:
        return _transcribe(course, assignment, file, record)
    if failure is not None:
        raise failure
    db_client.put_assignment_file_text(course, assignment, file, text)


def _read_text(
    course: str, assignment: str, file: str, found: dict, data: bytes, record: dict
) -> str:
    """Gemini's Markdown for one PDF's bytes; raises when the file or the answer is empty."""

    from pipeline import runner

    with tempfile.TemporaryDirectory() as tmp:
        path = runner._prepare_material(
            Path(tmp),
            file,
            data,
            f"{course}/{assignment} (assignment)",
            runner._display_name(found),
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


# ---- Gemini auto retry (docs/PIPELINE.md#auto-retry) ----


def _drop_retry(key: str) -> bool:
    """Forget a waiting retry and its attempt count, leaving the error; True iff one waited."""

    _attempts.pop(key, None)
    entry = _retries.pop(key, None)
    if entry is None:
        return False
    entry["handle"].cancel()
    record = _errors.get(key)
    if record is not None:
        record.pop("retry", None)
    return True


def _schedule_retry(course: str, assignment: str, file: str) -> None:
    """After a failure just recorded: arm the next retry if it is a transient Gemini one."""

    key = skey(course, assignment, file)
    record = _errors[key]
    nxt = (
        auto_retry.next_retry(_attempts.get(key, 0))
        if auto_retry.is_transient(record["code"], record["params"])
        else None
    )
    if nxt is None:
        _attempts.pop(key, None)
        return
    field, delay = nxt
    _retries[key] = {
        "course": course,
        "assignment": assignment,
        "file": file,
        "attempt": field["attempt"],
        "handle": asyncio.get_running_loop().call_later(delay, _fire_retry, key),
    }
    record["retry"] = field


def _fire_retry(key: str) -> None:
    """Timer callback: start the run again; one already running keeps the plain error."""

    entry = _retries.pop(key, None)
    if entry is None:
        return
    if key not in _errors:
        _attempts.pop(key, None)
        db_client.notify("runner")
        return
    if try_start(entry["course"], entry["assignment"], entry["file"]) == "started":
        _attempts[key] = entry["attempt"]  # try_start dropped the old count and error
    db_client.notify("runner")


def cancel_retry(course: str, assignment: str, file: str) -> bool:
    """Cancel the waiting retry; the error stays. False when none waits."""

    dropped = _drop_retry(skey(course, assignment, file))
    if dropped:
        db_client.notify("runner")
    return dropped


def run_retry_now(course: str, assignment: str, file: str) -> bool:
    """Fire the waiting retry now, as if its timer elapsed. False when none waits."""

    key = skey(course, assignment, file)
    entry = _retries.get(key)
    if entry is None:
        return False
    entry["handle"].cancel()
    _fire_retry(key)
    return True


def cancel_all_retries() -> None:
    """Drop every waiting retry, e.g. when the auto-retry switch goes off."""

    if any([_drop_retry(k) for k in list(_retries)]):
        db_client.notify("runner")
