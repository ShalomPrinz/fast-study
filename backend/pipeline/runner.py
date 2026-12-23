"""Per-lecture execution engine: step executors, in-flight tracking, orchestration.
All pipeline state, logic and scheduling lives here. See docs/PIPELINE.md."""

import asyncio
import json
import logging
import os
import tempfile
from contextlib import contextmanager
from datetime import datetime, timezone
from functools import partial
from pathlib import Path
from typing import NamedTuple, Optional

import sentry_sdk
from course import assignment_text
from course import merged as course_merged
from course import merged_summary as course_merged_summary
from course import runner as course_runner
from services import auto_retry, db_client, google_auth, notices, settings
from services.errors import (
    CONDITION_CODES,
    CodedError,
    app_files_blocked,
    own_fields,
)
from services.llm_client import GeminiRateLimitError

from pipeline.extract_text import extract_text
from pipeline.material_types import (
    MAX_GEMINI_FILE_BYTES,
    attached_materials,
    gemini_mime,
    needs_extraction,
)
from pipeline.strip_audio import prepare_audio, strip_audio
from pipeline.summarize import (
    generate_assignment_doc,
    summarize,
    summarize_materials,
)
from pipeline.summary_figures import (
    FigureSources,
    apply_replacements,
    crop_pdf_links,
    next_figure_number,
    raw_pdf_links,
)
from pipeline.to_pdf import PdfRenderError, convert_to_pdf
from pipeline.transcribe import (
    PARTIAL_META,
    PARTIAL_TXT,
    TranscribeRateLimitError,
    transcribe_audio,
)
from pipeline.upload_to_drive import upload_to_drive

log = logging.getLogger("runner")

RECITATIONS_DIR = "Recitations"
# The kinds whose summary may carry the slides' graphs; an assignment's documents never do.
FIGURE_KINDS = ("lecture", "recitation")
# `audio` is the first slot for a lecture's video; for an uploaded original audio `next_step`
# puts `prepare` (same output, its own timing key) in that slot, so it is in STEP_OUTPUT only.
STEP_ORDER = ["audio", "transcribe", "summarize", "pdf", "drive"]
STEP_OUTPUT = {
    "audio": "audio.mp3",
    "prepare": "audio.mp3",
    "transcribe": "transcript.txt",
    "summarize": "summary.md",
    "pdf": "summary.pdf",
    "drive": "drive_url.txt",
}
# Dotfiles beside summary.pdf: the classified non-fatal warning (rides the tree as the
# summary.pdf entry's `warning`), and the generated LaTeX kept only on a hard failure.
PDF_WARNING_FILE = ".pdf_warning"
PDF_BUILD_TEX_FILE = ".pdf_build.tex"
# Empty marker: summary.md still holds uncropped PDF figure links (a failed box call).
FIGURES_PENDING_FILE = ".figures_pending"
ORIGINAL_SUMMARY_FILE = "original_summary.md"

# Strong refs: the loop holds tasks weakly, so an unreferenced one can be collected mid-run.
_tasks: set[asyncio.Task] = set()

_locks: dict[
    tuple[str, str, str], asyncio.Lock
] = {}  # per-lecture; created lazily via setdefault
_in_flight: dict[
    str, dict
] = {}  # skey → entry; cleared at a pipeline's end (run_all: at the handover) or a lone step's
# run_all's finished lecture, left in _in_flight so /status never reads empty between lectures;
# the next step start replaces it in the same update, and run_all clears it when nothing does.
_handover: str | None = None
_errors: dict[
    str, dict
] = {}  # skey → last error record (see _error_record); survives after _in_flight clears
# The `scope` of notices.recent() that GET /status returns.
NOTICE_SCOPE = "pipeline"
_runner_status: dict = {"running": False, "total": 0, "done": 0, "last_error": None}
# Run-scoped; the {message, params} of Gemini's DAILY quota error that blocked summarize, reset
# by run_all. Every lecture it then stops carries the same facts as the one that hit the limit.
_summarize_block: dict | None = None
# Same shape for Groq's rate limit, which stops run_all before it transcribes further lectures.
_transcribe_block: dict | None = None

# The two codes a Gemini daily quota produces: the lecture that hit it, and every lecture run_all
# then stopped. Membership — not equality with one string — is what lifts the block on a retry.
_GEMINI_QUOTA_CODES = frozenset({"gemini_quota_exhausted", "gemini_quota_blocked"})
_GROQ_LIMIT_CODES = frozenset({"groq_rate_limited", "groq_rate_limit_blocked"})


# The steps that call Gemini, the only ones auto retry re-runs. `figures` runs only on request or
# retry: it is in no step list, so no pipeline or run-all reaches it.
_GEMINI_STEPS = frozenset({"summarize", "intuition", "solution", "figures"})
# skey → the waiting retry: the lecture, the failed step, the `origin` to replay ("step" for a lone
# step, "pipeline" for a pipeline/queue run), its `attempt` number and the timer handle.
_retries: dict[str, dict] = {}
# skey → retries already fired for the failure being retried; kept while one runs, so the next
# failure knows which attempt it is. Cleared by success, a non-transient failure or a manual run.
_attempts: dict[str, int] = {}


class QueueEntry(NamedTuple):
    """One lecture waiting for the runner, and how far this trigger may take it."""

    course: str
    lecture: str
    kind: str
    depth: str  # "full" — every remaining step; "audio" — audio.mp3 and no further


_queue: list[
    QueueEntry
] = []  # drained in order by run_all; in memory only, a restart empties it

# The key of the head entry run_all has begun but whose first step has not yet started: it stays
# in _queue until _run_step_unlocked puts it in _in_flight, so /status never shows it in neither.
_started: tuple[str, str, str] | None = None
# True when enqueue refused an arrival because its key is `_started`: that arrival's video is on
# disk, so a skip decided on a read taken before it would lose it. Reset per started entry.
_head_arrival_refused = False
# True when a `full` trigger was refused for the entry run_all is on: an `audio` run then goes on through
# the whole pipeline instead of stopping at audio.mp3. Reset per started entry.
_head_wants_full = False

# Lectures whose lock only an auto-remove sweep holds, for one removal call: a trigger finding the
# lock held so waits for it instead of being refused or skipped (docs/PIPELINE.md, Auto-remove).
_removing: set[tuple[str, str, str]] = set()

# Lectures whose run a new source replaced, until what that run made is deleted: no run builds on it before.
_superseded: set[str] = set()
# Everything a step writes from the source; a run that was mid-step when the new one landed rewrote some.
_DERIVED_FILES = (
    *STEP_OUTPUT.values(),
    ORIGINAL_SUMMARY_FILE,
    PARTIAL_TXT,
    PARTIAL_META,
)


def _unqueue(key: tuple[str, str, str]) -> None:
    """Drop every queue entry for this lecture; the run's own entry leaves with no await between
    this and the _in_flight write that follows."""

    _queue[:] = [q for q in _queue if q[:3] != key]


def _drop_entry(entry: QueueEntry) -> None:
    """Drop this queue entry only, never a later entry that arrived for the same lecture."""

    _queue[:] = [q for q in _queue if q is not entry]


def _lkey(course: str, lecture: str, kind: str) -> tuple[str, str, str]:
    """Tuple key into _locks — the dict holds Lock objects, not serialisable data."""

    return (course, lecture, kind)


def _skey(course: str, lecture: str, kind: str) -> str:
    """String key into _in_flight and _errors; appears verbatim in /status output."""

    return f"{course}||{lecture}||{kind}"


def _error_record(
    step: str,
    message: str,
    *,
    code: str | None = None,
    params: dict | None = None,
    blocked: bool = False,
) -> dict:
    """One /status error: the failed step, its machine code and named params beside the
    developer-facing message, `provider` for a Gemini quota or Groq rate limit, and `blocked`
    when run_all stopped this lecture on another's limit rather than it hitting one."""

    code = code or "unknown_error"
    return {
        "step": step,
        "message": message,
        "code": code,
        "params": params or {},
        "provider": "gemini"
        if code in _GEMINI_QUOTA_CODES
        else "groq"
        if code in _GROQ_LIMIT_CODES
        else None,
        "blocked": blocked,
    }


def _missing_prerequisite(message: str, file: str, step: str) -> dict:
    """An executor whose input file is not there yet — one code whichever step asked."""

    return {
        "status": "error",
        "message": message,
        "code": "missing_prerequisite",
        "params": {"file": file, "step": step},
    }


def _failed(exc: Exception) -> dict:
    """An executor's error result, carrying the exception's own code and params when it names
    itself; an untyped one falls back to `unknown_error` in `_error_record`."""

    result = {"status": "error", "message": str(exc)}
    fields = own_fields(exc)
    if fields:
        result["code"], result["params"] = fields
    return result


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def get_status() -> dict:
    """Snapshot of all live state; returned verbatim by GET /status."""

    return {
        "runner": dict(_runner_status),
        "in_flight": [
            *_in_flight.values(),
            *course_merged.engine.in_flight(),
            *course_merged_summary.engine.in_flight(),
            *assignment_text.engine.in_flight(),
        ],
        "errors": {
            **_errors,
            **course_merged.engine.errors,
            **course_merged_summary.engine.errors,
            **assignment_text.engine.errors,
        },
        "queue": [entry._asdict() for entry in _queue],
        "overview_running": course_runner.active_courses(),
        "notices": notices.recent(NOTICE_SCOPE),
    }


_prune_task: asyncio.Task | None = None
_prune_dirty = False


def schedule_prune() -> asyncio.Task:
    """Start a stale-error prune, or join the one running; a join marks it dirty so one more
    prune follows, since the running one may have read the tree before the caller's change."""

    global _prune_task, _prune_dirty
    if _prune_task is None or _prune_task.done():
        _prune_task = asyncio.get_running_loop().create_task(_prune_until_clean())
    else:
        _prune_dirty = True
    return _prune_task


def _spawn(coro) -> None:
    task = asyncio.create_task(coro)
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)


async def _prune_until_clean() -> None:
    global _prune_dirty
    while True:
        _prune_dirty = False
        await _prune()
        if not _prune_dirty:
            return


async def prune_stale_errors() -> None:
    """Run (or join) a prune and wait for it."""

    await asyncio.shield(schedule_prune())


async def _prune() -> None:
    """Drop errors whose lecture no longer exists: a rename or delete never reaches the runner.
    Any existing lecture keeps its error whatever files it has, since a step may run off any of them.
    Pings SSE when it removed something, so clients refetch a /status that was built before it."""

    if (
        not _errors
        and not course_merged.engine.errors
        and not course_merged_summary.engine.errors
        and not assignment_text.engine.errors
    ):
        return
    # A record written while the tree is fetched postdates it, so only earlier ones may go.
    before = dict(_errors)
    merged_before = dict(course_merged.engine.errors)
    summary_before = dict(course_merged_summary.engine.errors)
    text_before = dict(assignment_text.engine.errors)
    try:
        tree = await asyncio.to_thread(db_client.get_tree)
    except Exception:
        return  # database unreachable: keep what we have rather than lose real failures
    live = {
        _skey(c["name"], lec["name"], kind)
        for c in tree
        for kind, key in (("lecture", "lectures"), ("recitation", "recitations"))
        for lec in c.get(key) or []
    } | {
        _skey(c["name"], a["name"], "assignment")
        for c in tree
        for a in c.get("assignments") or []
    }
    live_files = {
        (c["name"], a["name"], f["name"])
        for c in tree
        for a in c.get("assignments") or []
        for f in a.get("files") or []
    }
    removed = False
    for skey, record in before.items():
        if skey not in live and skey not in _in_flight and _errors.get(skey) is record:
            _drop_retry(skey)
            del _errors[skey]
            _superseded.discard(skey)
            removed = True
    live_courses = {c["name"] for c in tree}
    course_gone = lambda key, _record: key.split("||", 1)[0] not in live_courses
    if course_merged.engine.prune_errors(merged_before, course_gone):
        removed = True
    if course_merged_summary.engine.prune_errors(summary_before, course_gone):
        removed = True
    if assignment_text.engine.prune_errors(
        text_before,
        lambda _key, r: (r["course"], r["lecture"], r["file"]) not in live_files,
    ):
        removed = True
    if removed:
        db_client.notify("runner")


# ---- Gemini auto retry (docs/PIPELINE.md#auto-retry) ----


def _drop_retry(skey: str) -> bool:
    """Forget a lecture's waiting retry and its attempt count, leaving its error; True iff one
    was waiting. Pings nothing: callers either notify or are about to."""

    _attempts.pop(skey, None)
    entry = _retries.pop(skey, None)
    if entry is None:
        return False
    entry["handle"].cancel()
    record = _errors.get(skey)
    if record is not None:
        record.pop("retry", None)
    return True


def cancel_retry(course: str, lecture: str, kind: str) -> bool:
    """Cancel the waiting retry of one lecture/assignment step; its error stays. False when none waits."""

    dropped = _drop_retry(_skey(course, lecture, kind))
    if dropped:
        db_client.notify("runner")
    return dropped


def run_retry_now(course: str, lecture: str, kind: str) -> bool:
    """Fire the waiting retry now, as if its timer elapsed. False when none waits."""

    skey = _skey(course, lecture, kind)
    entry = _retries.get(skey)
    if entry is None:
        return False
    entry["handle"].cancel()
    _fire_retry(skey)
    return True


def cancel_all_retries() -> None:
    """Drop every waiting retry, e.g. when the auto-retry switch goes off."""

    dropped = [_drop_retry(skey) for skey in list(_retries)]
    if any(dropped):
        db_client.notify("runner")


def _schedule_retry(
    course: str, lecture: str, kind: str, step: str, origin: str
) -> None:
    """After a Gemini failure just recorded in _errors: arm the next retry if the failure is
    transient and the count is not spent, else forget the attempts."""

    skey = _skey(course, lecture, kind)
    record = _errors[skey]
    nxt = (
        auto_retry.next_retry(_attempts.get(skey, 0))
        if step in _GEMINI_STEPS
        and auto_retry.is_transient(record["code"], record["params"])
        else None
    )
    if nxt is None:
        _attempts.pop(skey, None)
        return
    field, delay = nxt
    _retries[skey] = {
        "course": course,
        "lecture": lecture,
        "kind": kind,
        "step": step,
        "origin": origin,
        "attempt": field["attempt"],
        "handle": asyncio.get_running_loop().call_later(delay, _fire_retry, skey),
    }
    record["retry"] = field


def _fire_retry(skey: str) -> None:
    """Timer callback: replay the original request through the normal entry point. A lecture
    that cannot start (busy, vanished from the queue's view) keeps its plain error."""

    entry = _retries.pop(skey, None)
    if entry is None:
        return
    course, lecture, kind = entry["course"], entry["lecture"], entry["kind"]
    record = _errors.get(skey)
    if record is None:  # the error was dropped (rename/delete): nothing to retry
        _attempts.pop(skey, None)
        db_client.notify("runner")
        return
    _attempts[skey] = entry["attempt"]
    record.pop("retry", None)
    if entry["origin"] == "pipeline":
        started = enqueue(QueueEntry(course, lecture, kind, "full"), retry=True)
    elif kind == ASSIGNMENT_KIND:
        started = (
            try_run_assignment_step(course, lecture, entry["step"], retry=True)
            == "started"
        )
    else:
        started = (
            try_run_step(course, lecture, kind, entry["step"], retry=True) == "started"
        )
    if not started:
        _attempts.pop(skey, None)
        log.info(
            "%s/%s (%s): retry skipped, the lecture is busy", course, lecture, kind
        )
    db_client.notify("runner")


def _arm_figures_retry(
    course: str, lecture: str, kind: str, failed: dict | None
) -> None:
    """Once a run that left `.figures_pending` has finished its steps, record the box failure as a
    `figures` error and arm its retry; a run that ended on another error keeps that one."""

    skey = _skey(course, lecture, kind)
    if failed is None or skey in _errors:
        return
    _errors[skey] = _error_record(
        "figures", failed["message"], code=failed["code"], params=failed["params"]
    )
    _schedule_retry(course, lecture, kind, "figures", "step")
    db_client.notify("runner", "tree")


# ---- empty-file guard ----

# A 0-byte pipeline file means the producing tool returned success with no content
# and raised nothing, so map each file to its likely cause for the error message.
EMPTY_FILE_ISSUES: dict[str, str] = {
    "video.mp4": "the source video is empty or was not fully uploaded",
    "source_audio": "the original audio is empty or was not fully uploaded",
    "audio.mp3": "ffmpeg produced no audio — the video may have no audio track or be corrupt",
    "transcript.txt": "Whisper returned no text — the audio may be silent or corrupt",
    "summary.md": "Gemini returned no text",
    "intuition.md": "Gemini returned no text",
    "solution.md": "Gemini returned no text",
    "summary.pdf": "pandoc produced an empty PDF — summary.md may be empty or malformed",
    "drive_url.txt": "the Drive upload returned no share URL",
}


def _require_nonempty(filename: str, data: bytes | int) -> None:
    """Reject a 0-byte pipeline file (bytes or a size) at every read and write — advancing on one
    (`next_step` counts it as "exists") surfaces a misleading downstream error."""

    if not (data if isinstance(data, int) else len(data)):
        hint = EMPTY_FILE_ISSUES.get(filename)
        # The hint is prose, so it rides the message only: `file` is what a renderer keys off.
        raise CodedError(
            f"{filename} is empty" + (f" — {hint}" if hint else ""),
            "empty_file",
            file=filename,
        )


# The one file each step's Gemini call writes; an empty one is an HTTP 200 with no text.
_GEMINI_STEP_FILES = {
    "summarize": "summary.md",
    "intuition": "intuition.md",
    "solution": "solution.md",
}


def _is_condition(step: str, code: str | None, params: dict) -> bool:
    """A provider/user condition, not a bug: a CONDITION_CODES code, or the empty file the
    step's own Gemini call wrote. The same file empty in another step is our bug."""

    return code in CONDITION_CODES or (
        code == "empty_file" and _GEMINI_STEP_FILES.get(step) == params.get("file")
    )


# ---- db_workspace ----


@contextmanager
def _db_workspace(course: str, lecture: str, kind: str, *, download=(), upload=()):
    """Tempdir scoped to one pipeline step: downloads named inputs and uploads named
    outputs on clean exit, guarding both ends against 0-byte files."""

    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        paths = {name: tmp_path / name for name in set(download) | set(upload)}
        for name in download:
            size = db_client.download_file(course, lecture, kind, name, paths[name])
            _require_nonempty(name, size)
        yield paths
        for name in upload:
            _require_nonempty(name, paths[name].stat().st_size)
            db_client.upload_file(course, lecture, kind, name, paths[name])


# ---- Step executors ----


def _exec_audio(course: str, lecture: str, kind: str) -> dict:
    """Strip audio from video.mp4 → audio.mp3 via ffmpeg. Returns {status: done|error}."""

    try:
        if not db_client.file_exists(course, lecture, kind, "video.mp4"):
            return _missing_prerequisite(
                "video.mp4 is required", "video.mp4", "download"
            )
        # ffmpeg reads the stored video in place: a multi-GB copy into RAM is the cost avoided.
        video = db_client.get_video_path(course, lecture, kind)
        if video.is_file() and video.stat().st_size == 0:
            _require_nonempty("video.mp4", b"")
        with _db_workspace(course, lecture, kind, upload=["audio.mp3"]) as ws:
            strip_audio(str(video), str(ws["audio.mp3"]))
        return {"status": "done"}
    except Exception as e:
        return _failed(e)


def _exec_prepare(course: str, lecture: str, kind: str) -> dict:
    """Re-encode the original audio → audio.mp3 via ffmpeg. Returns {status: done|error}."""

    try:
        source = db_client.get_source_audio(course, lecture, kind)
        if source is None:
            return _missing_prerequisite(
                "source_audio is required — add the lecture's audio file first",
                "source_audio",
                "prepare",
            )
        # Read in place like the video: a long recording is never copied through RAM.
        path = source["path"]
        if path.is_file() and path.stat().st_size == 0:
            _require_nonempty("source_audio", b"")
        with _db_workspace(course, lecture, kind, upload=["audio.mp3"]) as ws:
            prepare_audio(str(path), str(ws["audio.mp3"]))
        return {"status": "done"}
    except Exception as e:
        return _failed(e)


def _persist_transcribe_partial(
    course: str, lecture: str, kind: str, tmp: Path
) -> None:
    """Persist transcription partial state. Runs on any transcribe mid-run failure."""

    for name in (PARTIAL_TXT, PARTIAL_META):
        p = tmp / name
        if p.exists():
            db_client.put_file_bytes(course, lecture, kind, name, p.read_bytes())


def _exec_transcribe(course: str, lecture: str, kind: str) -> dict:
    """Transcribe audio.mp3 → transcript.txt via Groq Whisper, resuming from partial state if present.
    A Groq 429 is an error flagged `groq_limit`, its partial transcript kept for the next run."""

    try:
        if not db_client.file_exists(course, lecture, kind, "audio.mp3"):
            return _missing_prerequisite(
                "audio.mp3 is required — run Extract Audio first", "audio.mp3", "audio"
            )

        with tempfile.TemporaryDirectory() as tmp:
            audio_path = Path(tmp) / "audio.mp3"
            _require_nonempty(
                "audio.mp3",
                db_client.download_file(course, lecture, kind, "audio.mp3", audio_path),
            )

            # Resume validates audio mtime+size against the meta, and re-downloading gives
            # audio a fresh mtime — so restore the recorded mtime or resume restarts from 0.
            partial_meta_bytes = None
            if db_client.file_exists(course, lecture, kind, PARTIAL_META):
                partial_meta_bytes = db_client.get_file_bytes(
                    course, lecture, kind, PARTIAL_META
                )
                (Path(tmp) / PARTIAL_META).write_bytes(partial_meta_bytes)
            if db_client.file_exists(course, lecture, kind, PARTIAL_TXT):
                (Path(tmp) / PARTIAL_TXT).write_bytes(
                    db_client.get_file_bytes(course, lecture, kind, PARTIAL_TXT)
                )
            if partial_meta_bytes is not None:
                try:
                    meta = json.loads(partial_meta_bytes.decode("utf-8"))
                    mtime = meta.get("audio_mtime")
                    if isinstance(mtime, (int, float)):
                        os.utime(audio_path, (mtime, mtime))
                except (json.JSONDecodeError, OSError):
                    pass

            try:
                transcript = transcribe_audio(str(audio_path))
            except TranscribeRateLimitError as e:
                _persist_transcribe_partial(course, lecture, kind, Path(tmp))
                return {**_failed(e), "groq_limit": True}
            except Exception as e:
                _persist_transcribe_partial(course, lecture, kind, Path(tmp))
                return _failed(e)

            transcript_bytes = transcript.encode("utf-8")
            _require_nonempty("transcript.txt", transcript_bytes)
            db_client.put_file_bytes(
                course, lecture, kind, "transcript.txt", transcript_bytes
            )
            db_client.delete_file(course, lecture, kind, PARTIAL_TXT)
            db_client.delete_file(course, lecture, kind, PARTIAL_META)
            return {"status": "done"}
    except Exception as e:
        return _failed(e)


def _display_name(entry: dict) -> str:
    return entry.get("filename") or entry["name"]


def _too_large(files: str, size: int) -> CodedError:
    limit_mb = MAX_GEMINI_FILE_BYTES // (1024 * 1024)
    return CodedError(
        f"attached materials over {limit_mb} MB: {files} — turn them off",
        "material_too_large",
        files=files,
        limit_mb=limit_mb,
        size_mb=round(size / (1024 * 1024), 1),
    )


def _check_sizes(entries: list[dict]) -> None:
    """Refuse a selection holding a file over Gemini's cap, before anything is downloaded.
    Office files are exempt: only their extracted text is sent, and `_prepare_material` caps that."""

    big = [
        e
        for e in entries
        if e.get("size", 0) > MAX_GEMINI_FILE_BYTES and not needs_extraction(e["name"])
    ]
    if big:
        raise _too_large(
            ", ".join(_display_name(e) for e in big), max(e["size"] for e in big)
        )


def _prepare_material(
    dest: Path, name: str, data: bytes, label: str, display: str | None = None
) -> Path | None:
    """Write one material into `dest` as the file to send: an Office file as its extracted text,
    refused `material_too_large` past the cap. None, with a log line naming `label`, for an empty or unreadable one."""

    if not data:
        log.warning("%s: skipping empty material %s", label, name)
        return None
    path = dest / name
    path.write_bytes(data)
    if needs_extraction(name):
        try:
            text = extract_text(path, name.rsplit(".", 1)[-1].lower())
        except Exception as e:
            log.warning("%s: skipping unreadable material %s: %s", label, name, e)
            return None
        if not text.strip():
            log.warning("%s: skipping material %s with no text", label, name)
            return None
        encoded = text.encode("utf-8")
        if len(encoded) > MAX_GEMINI_FILE_BYTES:
            raise _too_large(display or name, len(encoded))
        path = dest / f"{name}.txt"
        path.write_bytes(encoded)
    return path


def _download_materials(
    course: str, lecture: str, kind: str, dest: Path, entries: list[dict] | None = None
) -> list[tuple[str, Path]]:
    """Fetch the attached materials (or the given selection) into `dest` as (name, file to send);
    an Office file is sent as extracted text. An empty or unreadable one is skipped, not fatal."""

    if entries is None:
        entries = attached_materials(db_client.list_materials(course, lecture, kind))
    sent: list[tuple[str, Path]] = []
    for entry in entries:
        name = entry["name"]
        data = db_client.get_file_bytes(course, lecture, kind, name)
        path = _prepare_material(
            dest, name, data, f"{course}/{lecture} ({kind})", _display_name(entry)
        )
        if path is not None:
            sent.append((name, path))
    return sent


def _figure_sources(kind: str) -> FigureSources | None:
    """An empty source bag when this summary should carry the slides' graphs, else None."""

    if settings.summary_figures() and kind in FIGURE_KINDS:
        return FigureSources()
    return None


def _store_figures(
    course: str, lecture: str, kind: str, files: dict[str, bytes]
) -> None:
    """Write the new summary's figures, each best-effort: a failed write is logged and skipped, its
    link vanishing at render. The old ones were cleared before the summary was written."""

    for name, data in files.items():
        try:
            db_client.put_figure(course, lecture, kind, name, data)
        except Exception as e:
            log.warning(
                "%s/%s (%s): could not store %s: %s", course, lecture, kind, name, e
            )


def _summarize_from_materials(
    course: str,
    lecture: str,
    kind: str,
    entries: list[dict],
    figures: FigureSources | None = None,
) -> tuple[str, list[str]]:
    """Summarize a materials-only lecture from its attached files alone; every one empty is a
    step error. Returns the summary and the names sent."""

    with tempfile.TemporaryDirectory() as tmp:
        sent = _download_materials(course, lecture, kind, Path(tmp), entries)
        if not sent:
            raise CodedError("every attached material is empty", "materials_empty")
        log.info("Summarize: no transcript — %d materials only", len(sent))
        paths = [p for _, p in sent]
        if figures is None:
            return summarize_materials(paths), [n for n, _ in sent]
        figures.add_materials(
            sent, {e["name"]: _display_name(e) for e in entries}, Path(tmp)
        )
        return summarize_materials(paths, figures), [n for n, _ in sent]


def _summarize_source(course: str, lecture: str, kind: str) -> list[dict] | None:
    """The single summarize readiness rule: [] for the transcript path, the attached material
    listing for a lecture with no video.mp4/original audio/audio.mp3, or None when there is no
    input yet."""

    if db_client.file_exists(course, lecture, kind, "transcript.txt"):
        return []
    if (
        db_client.file_exists(course, lecture, kind, "video.mp4")
        or db_client.file_exists(course, lecture, kind, "audio.mp3")
        or db_client.get_source_audio(course, lecture, kind) is not None
    ):
        return None
    return attached_materials(db_client.list_materials(course, lecture, kind)) or None


def _record_used_materials(course: str, lecture: str, kind: str, names: list[str]):
    """Record the attached selection (skipped files included, so it matches what the UI has
    attached). Best-effort: the summary is already written, so a failed record never fails the run."""

    try:
        db_client.put_summary_materials(course, lecture, kind, names)
    except Exception as e:
        log.warning(
            "%s/%s (%s): could not record summary materials: %s",
            course,
            lecture,
            kind,
            e,
        )


def _set_figures_pending(course: str, lecture: str, kind: str, pending: bool) -> bool:
    """Write (`pending`) or drop the `.figures_pending` marker, best-effort: the summary is already
    stored, so a failing marker call is logged, never the step's failure. True iff a write landed."""

    try:
        if pending:
            db_client.put_file_bytes(course, lecture, kind, FIGURES_PENDING_FILE, b"")
        else:
            db_client.delete_file(course, lecture, kind, FIGURES_PENDING_FILE)
        return pending
    except Exception as e:
        log.warning(
            "%s/%s (%s): could not %s %s: %s",
            course,
            lecture,
            kind,
            "write" if pending else "drop",
            FIGURES_PENDING_FILE,
            e,
        )
        return False


def _exec_summarize(course: str, lecture: str, kind: str) -> dict:
    """Summarize transcript.txt → summary.md via Gemini, passing every attached material;
    a materials-only lecture summarizes from them alone. A daily Gemini 429 is flagged."""

    try:
        entries = _summarize_source(course, lecture, kind)
        if entries is None:
            return _missing_prerequisite(
                "transcript.txt is required — run Transcribe first",
                "transcript.txt",
                "transcribe",
            )
        figures = _figure_sources(kind)
        if entries:
            _check_sizes(entries)
            summary, used = _summarize_from_materials(
                course, lecture, kind, entries, figures
            )
            recorded = [e["name"] for e in entries]
            # A video or audio that landed mid-summarize supersedes the materials: write nothing and
            # fail, so the run stops and the transcribe path is what runs next.
            if (
                db_client.file_exists(course, lecture, kind, "video.mp4")
                or db_client.get_source_audio(course, lecture, kind) is not None
            ):
                log.info(
                    "Summarize: source arrived mid-run — discarding materials summary"
                )
                return _missing_prerequisite(
                    "the source arrived during summarize — run Transcribe first",
                    "transcript.txt",
                    "transcribe",
                )
        else:
            selected = attached_materials(
                db_client.list_materials(course, lecture, kind)
            )
            _check_sizes(selected)
            with _db_workspace(
                course, lecture, kind, download=["transcript.txt"]
            ) as ws:
                transcript = ws["transcript.txt"]
                sent = _download_materials(
                    course, lecture, kind, transcript.parent, selected
                )
                log.info(
                    "Summarize: %s",
                    f"{len(sent)} materials found — passing to Gemini"
                    if sent
                    else "no materials found — transcript only",
                )
                paths = [p for _, p in sent]
                if figures is None:
                    summary = summarize(transcript, paths)
                else:
                    figures.add_materials(
                        sent,
                        {e["name"]: _display_name(e) for e in selected},
                        transcript.parent,
                    )
                    summary = summarize(transcript, paths, figures)
                used = [n for n, _ in sent]
                recorded = [e["name"] for e in selected]
        # Gemini can return HTTP 200 with no text (e.g. finish_reason MALFORMED_RESPONSE).
        _require_nonempty("summary.md", summary.encode("utf-8"))
        # With the setting on, clear the old figures first: a failed clear then fails the step having
        # written nothing, so the pdf step never renders old figN files under new links.
        if figures is not None:
            db_client.delete_figures(course, lecture, kind)
        db_client.put_summary(course, lecture, kind, summary, fresh=True)
        if kind in FIGURE_KINDS and figures is not None:
            _store_figures(course, lecture, kind, figures.files)
        _record_used_materials(course, lecture, kind, recorded)
        result = {"status": "done", "usedMaterial": bool(used)}
        if kind in FIGURE_KINDS:
            failed = figures.boxes_failed if figures is not None else None
            marked = _set_figures_pending(course, lecture, kind, failed is not None)
            if failed is not None and marked:
                result["figures_failed"] = {
                    "message": str(failed),
                    "code": failed.code,
                    "params": failed.params,
                }
        return result
    except GeminiRateLimitError as e:
        return {**_failed(e), "daily_quota": e.info["is_daily"]}
    except Exception as e:
        return _failed(e)


def _exec_figures(course: str, lecture: str, kind: str) -> dict:
    """Crop the raw PDF figure links a failed box call left in summary.md and rewrite only those
    lines. `changed` means the PDF is stale; a failed box call changes nothing and fails."""

    try:
        if not db_client.file_exists(course, lecture, kind, "summary.md"):
            _drop_pending_marker(course, lecture, kind)
            return {"status": "done", "changed": False}
        summary = db_client.get_summary(course, lecture, kind)
        links = raw_pdf_links(summary)
        if not links:
            _drop_pending_marker(course, lecture, kind)
            return {"status": "done", "changed": False}
        wanted = {link.material for link in links}
        entries = [
            e
            for e in db_client.list_materials(course, lecture, kind)
            if e["name"] in wanted and e["name"].lower().endswith(".pdf")
        ]
        sources = FigureSources()
        with tempfile.TemporaryDirectory() as tmp:
            for name, path in _download_materials(
                course, lecture, kind, Path(tmp), entries
            ):
                sources.pdfs[name] = path
            first = next_figure_number(
                db_client.list_figures(course, lecture, kind), summary
            )
            pairs = crop_pdf_links(summary, sources, first)
        # Figures first, so a link never points at a figure that is not stored yet.
        for name, data in sources.files.items():
            db_client.put_figure(course, lecture, kind, name, data)
        if sources.files:
            db_client.notify("tree")
        # Re-read right before the write so a mid-call edit survives. A crop is no user edit: plain
        # file writes (no `put_summary`) take no revert snapshot and keep .summary_materials.json.
        current = db_client.get_summary(course, lecture, kind)
        rewritten = apply_replacements(current, pairs)
        if db_client.file_exists(course, lecture, kind, ORIGINAL_SUMMARY_FILE):
            original = db_client.get_file_bytes(
                course, lecture, kind, ORIGINAL_SUMMARY_FILE
            ).decode("utf-8")
            cropped = apply_replacements(original, pairs)
            if cropped != original and cropped.strip():
                db_client.put_file_bytes(
                    course, lecture, kind, ORIGINAL_SUMMARY_FILE, cropped.encode()
                )
        if rewritten != current:
            _require_nonempty("summary.md", rewritten.encode("utf-8"))
            db_client.put_file_bytes(
                course, lecture, kind, "summary.md", rewritten.encode("utf-8")
            )
        db_client.notify("tree")
        # Kept while a raw line is left (an edited caption); best-effort, since a later run's
        # no-links path clears it and this run must still refresh the PDF.
        if not raw_pdf_links(rewritten):
            try:
                db_client.delete_file(course, lecture, kind, FIGURES_PENDING_FILE)
            except Exception as e:
                log.warning(
                    "%s/%s (%s): could not drop the marker: %s",
                    course,
                    lecture,
                    kind,
                    e,
                )
            db_client.notify("tree")
        return {"status": "done", "changed": True}
    except Exception as e:
        return _failed(e)


def _drop_pending_marker(course: str, lecture: str, kind: str) -> None:
    """Drop the marker when there is nothing left to crop; a failing delete fails the step."""

    db_client.delete_file(course, lecture, kind, FIGURES_PENDING_FILE)
    db_client.notify("tree")


def _drop_marker(course: str, lecture: str, kind: str, name: str) -> None:
    """Best-effort delete of a render marker: it runs after the render's real outcome is
    already persisted, so a failing cleanup call must not restate that outcome."""

    try:
        db_client.delete_file(course, lecture, kind, name)
    except Exception:
        log.exception("failed to delete %s", name)


def _download_figures(course: str, lecture: str, kind: str, dest: Path) -> None:
    """Fetch the summary's figures into `dest/figures/`, beside the markdown that links them."""

    names = db_client.list_figures(course, lecture, kind)
    if not names:
        return
    (dest / "figures").mkdir()
    for name in names:
        (dest / "figures" / name).write_bytes(
            db_client.get_figure(course, lecture, kind, name)
        )


def _exec_pdf(course: str, lecture: str, kind: str, *, fresh: bool = False) -> dict:
    """Render summary.md → summary.pdf via pandoc/tectonic. A render that errored but still
    produced a usable PDF is `done` with the warning persisted to .pdf_warning."""

    try:
        if not db_client.file_exists(course, lecture, kind, "summary.md"):
            return _missing_prerequisite(
                "summary.md is required — run Summarize first",
                "summary.md",
                "summarize",
            )
        if fresh:
            # A PDF the database cannot delete (a viewer holds it) is one the upload cannot
            # overwrite either, so fail with its code before the render rather than after.
            db_client.delete_file(course, lecture, kind, "summary.pdf")
        with _db_workspace(course, lecture, kind, upload=["summary.pdf"]) as ws:
            # summary.md comes from get_summary (envelope-wrapped), not get_file_bytes.
            md_path = ws["summary.pdf"].parent / "summary.md"
            md = db_client.get_summary(course, lecture, kind)
            _require_nonempty("summary.md", md.encode("utf-8"))
            md_path.write_text(md, encoding="utf-8")
            _download_figures(course, lecture, kind, md_path.parent)
            _, warning = convert_to_pdf(str(md_path))
        # After the workspace uploaded the PDF, so a warning never exists without it.
        # A clean render clears any stale warning (delete_file is a no-op when missing).
        if warning:
            db_client.put_file_bytes(
                course, lecture, kind, PDF_WARNING_FILE, warning.encode("utf-8")
            )
        else:
            _drop_marker(course, lecture, kind, PDF_WARNING_FILE)
        # The .tex a PREVIOUS hard failure left behind: any `l.<N>` now on offer indexes
        # this build, so a stale file would send the reader to the wrong line.
        _drop_marker(course, lecture, kind, PDF_BUILD_TEX_FILE)
        db_client.notify("tree")
        return {"status": "done"}
    except PdfRenderError as e:
        # Keep the generated .tex so the `l.<N>` in the message is lookup-able; it lives
        # in the render's tempdir, so the exception is what carries it out.
        stored_tex = False
        if e.tex_source:
            try:
                db_client.put_file_bytes(
                    course,
                    lecture,
                    kind,
                    PDF_BUILD_TEX_FILE,
                    e.tex_source.encode("utf-8"),
                )
                stored_tex = True
            except Exception:
                log.exception("failed to store %s", PDF_BUILD_TEX_FILE)
        # Any old summary.pdf survives, but overwriting the .tex just invalidated its
        # warning's `l.<N>`. Only that overwrite does — otherwise the old pair still agrees.
        if stored_tex:
            _drop_marker(course, lecture, kind, PDF_WARNING_FILE)
        return _failed(e)
    except Exception as e:
        return _failed(e)


def _exec_drive(course: str, lecture: str, kind: str) -> dict:
    """Upload summary.pdf to Google Drive and write the share URL to drive_url.txt."""

    try:
        if not db_client.file_exists(course, lecture, kind, "summary.pdf"):
            return _missing_prerequisite(
                "summary.pdf is required — run PDF first", "summary.pdf", "pdf"
            )
        # Checked before the workspace download: an unconnected Drive fails every queued
        # lecture, and each one would otherwise fetch its PDF first.
        google_auth.get_credentials("drive")
        # Recitations live under a Recitations/ subfolder of the course folder in Drive.
        subfolder = RECITATIONS_DIR if kind == "recitation" else None
        with _db_workspace(
            course, lecture, kind, download=["summary.pdf"], upload=["drive_url.txt"]
        ) as ws:
            url = upload_to_drive(
                str(ws["summary.pdf"]),
                course,
                f"{lecture}.pdf",
                subfolder=subfolder,
            )
            ws["drive_url.txt"].write_bytes(url.encode("utf-8"))
        return {"status": "done", "url": url}
    except Exception as e:
        return _failed(e)


# ---- Assignment docs ----

ASSIGNMENT_KIND = "assignment"
_NOT_THERE = ("file_not_found", "lecture_not_found")


def _assignment_inputs(
    course: str, entry: dict, dest: Path
) -> tuple[list[tuple[Path, str]], list[tuple[str, str, str]]]:
    """What Gemini gets for one assignment: supported attached files as (path, mime) and each chosen
    lecture's summary as (kind, name, text); gone or summary-less lectures are skipped, none left is `assignment_inputs_empty`."""

    name = entry["name"]
    chosen = [
        f
        for f in entry.get("files") or []
        if f.get("attach", True) and gemini_mime(f["name"])
    ]
    _check_sizes(chosen)
    files: list[tuple[Path, str]] = []
    for f in chosen:
        data = db_client.get_assignment_file_bytes(course, name, f["name"])
        path = _prepare_material(
            dest, f["name"], data, f"{course}/{name} (assignment)", _display_name(f)
        )
        if path is not None:
            files.append((path, gemini_mime(path.name)))
    summaries: list[tuple[str, str, str]] = []
    for lec in entry.get("lectures") or []:
        try:
            text = db_client.get_summary(course, lec["name"], lec["kind"])
        except db_client.DbClientError as e:
            if e.code not in _NOT_THERE:
                raise
            text = ""
        if not text.strip():
            log.info(
                "%s/%s (assignment): skipping %s %s, it has no summary",
                course,
                name,
                lec["kind"],
                lec["name"],
            )
            continue
        summaries.append((lec["kind"], lec["name"], text))
    if not files and not summaries:
        raise CodedError(
            "no attached file and no lecture summary to send", "assignment_inputs_empty"
        )
    return files, summaries


def _exec_assignment_doc(course: str, assignment: str, *, doc: str, **_opts) -> dict:
    """Generate `{doc}.md` from the assignment's inputs with Gemini, then render its PDF. `fresh`
    (in `_opts`) is ignored: the markdown is always new AI output. A quota hit is a plain error, never a block."""

    try:
        entry = db_client.get_assignment(course, assignment)
        with tempfile.TemporaryDirectory() as tmp:
            files, summaries = _assignment_inputs(course, entry, Path(tmp))
            text = generate_assignment_doc(doc, files, summaries)
        # Gemini can return HTTP 200 with no text.
        _require_nonempty(f"{doc}.md", text.encode("utf-8"))
        db_client.put_assignment_doc(course, assignment, doc, text, fresh=True)
    except Exception as e:
        return _failed(e)
    return _exec_assignment_pdf(course, assignment, doc=doc)


def _drop_generated(course: str, assignment: str, name: str) -> None:
    """`_drop_marker` for a `.generated/` file."""

    try:
        db_client.delete_generated(course, assignment, name)
    except Exception:
        log.exception("failed to delete %s", name)


def _exec_assignment_pdf(
    course: str, assignment: str, *, doc: str, fresh: bool = False
) -> dict:
    """Render `{doc}.md` → `{doc}.pdf` like `_exec_pdf`, keeping its warning and build-tex markers
    in `.generated/`."""

    pdf, warning_name, tex_name = (
        f"{doc}.pdf",
        f"{doc}.pdf_warning",
        f"{doc}.pdf_build.tex",
    )
    try:
        try:
            md = db_client.get_assignment_doc(course, assignment, doc)
        except db_client.DbClientError as e:
            if e.code != "file_not_found":
                raise
            return _missing_prerequisite(
                f"{doc}.md is required — generate it first", f"{doc}.md", doc
            )
        _require_nonempty(f"{doc}.md", md.encode("utf-8"))
        if fresh:
            db_client.delete_generated(course, assignment, pdf)
        with tempfile.TemporaryDirectory() as tmp:
            md_path = Path(tmp) / f"{doc}.md"
            md_path.write_text(md, encoding="utf-8")
            pdf_path, warning = convert_to_pdf(str(md_path))
            data = Path(pdf_path).read_bytes()
        _require_nonempty(pdf, data)
        db_client.put_generated(course, assignment, pdf, data)
        if warning:
            db_client.put_generated(
                course, assignment, warning_name, warning.encode("utf-8")
            )
        else:
            _drop_generated(course, assignment, warning_name)
        _drop_generated(course, assignment, tex_name)
        db_client.notify("tree")
        return {"status": "done"}
    except PdfRenderError as e:
        stored_tex = False
        if e.tex_source:
            try:
                db_client.put_generated(
                    course, assignment, tex_name, e.tex_source.encode("utf-8")
                )
                stored_tex = True
            except Exception:
                log.exception("failed to store %s", tex_name)
        if stored_tex:
            _drop_generated(course, assignment, warning_name)
        return _failed(e)
    except Exception as e:
        return _failed(e)


_ASSIGNMENT_EXECUTORS = {
    "intuition": partial(_exec_assignment_doc, doc="intuition"),
    "solution": partial(_exec_assignment_doc, doc="solution"),
    "intuition_pdf": partial(_exec_assignment_pdf, doc="intuition"),
    "solution_pdf": partial(_exec_assignment_pdf, doc="solution"),
}


_EXECUTORS = {
    "audio": _exec_audio,
    "prepare": _exec_prepare,
    "transcribe": _exec_transcribe,
    "summarize": _exec_summarize,
    "pdf": _exec_pdf,
    "drive": _exec_drive,
    "figures": _exec_figures,
}


def execute_step(course: str, lecture: str, kind: str, step: str) -> dict:
    """Public dispatch: called by backend_main.py route handlers."""

    return _EXECUTORS[step](course, lecture, kind)


# ---- Pipeline utilities ----


def enabled_steps() -> list[str]:
    """STEP_ORDER minus the steps their setting switches off. Read at call time, so
    POST /config flips a step for the running process."""

    if settings.drive_enabled():
        return list(STEP_ORDER)
    return [step for step in STEP_ORDER if step != "drive"]


def final_output() -> str:
    """The file that marks a lecture complete — drive_url.txt, or summary.pdf with Drive
    off. Completion stays pure file existence, so there is no marker file to keep in sync."""

    return STEP_OUTPUT[enabled_steps()[-1]]


# The files-map key for the uploaded original audio; its entry's `name` is `source_audio.<ext>`.
SOURCE_AUDIO = "source_audio"


def _has(files: dict, name: str) -> bool:
    entry = files.get(name)
    return bool(entry and entry.get("exists"))


def _present(files: dict, name: str) -> bool:
    """On disk, or reported removed by the tree: either way the step that produces it is done."""

    entry = files.get(name)
    return bool(entry and (entry.get("exists") or entry.get("removed")))


def _mark_removed(files: dict, removed: list[str]) -> dict:
    """Flag the names the tree's `removed` reports (absent, later artifact on disk) on a files map."""

    marked = dict(files)
    for name in removed:
        marked[name] = {**(marked.get(name) or {"exists": False}), "removed": True}
    return marked


def _has_source(files: dict) -> bool:
    """A video or an original audio (on disk, or reported removed) to start from."""

    return _present(files, "video.mp4") or _present(files, SOURCE_AUDIO)


def _with_source_audio(files: dict, node: dict) -> dict:
    """A tree node's files map plus its `sourceAudio` under SOURCE_AUDIO, which the tree keeps apart;
    an audio-sourced lecture whose original is gone (`sourceIsAudio`) gets it flagged removed."""

    source = node.get("sourceAudio")
    if source:
        return {**files, SOURCE_AUDIO: {"exists": True, "name": source["name"]}}
    if node.get("sourceIsAudio"):
        return {**files, SOURCE_AUDIO: {"exists": False, "removed": True}}
    return files


def is_materials_only(files: dict, materials: list) -> bool:
    """A lecture with attached materials and no video.mp4, original audio or audio.mp3, none
    removed — summarized from the materials alone."""

    return (
        not _has_source(files)
        and not _present(files, "audio.mp3")
        and bool(attached_materials(materials))
    )


def next_step(files: dict, materials_only: bool = False) -> Optional[str]:
    """The first enabled step whose output file is missing, or None once the final output
    exists; a materials-only lecture skips audio and transcribe. A removed output counts. The
    audio slot is `prepare` for an original audio, `audio` for a video (which wins if both)."""

    if _has(files, final_output()):
        return None
    for step in enabled_steps():
        if materials_only and step in ("audio", "transcribe"):
            continue
        if not _present(files, STEP_OUTPUT[step]):
            if (
                step == "audio"
                and not _has(files, "video.mp4")
                and _has(files, SOURCE_AUDIO)
            ):
                return "prepare"
            return step
    return None


def summarize_ready(course: str, lecture: str, kind: str) -> bool:
    """True when summarize has an input — see _summarize_source."""

    return _summarize_source(course, lecture, kind) is not None


def _lecture_pending(files: dict) -> bool:
    """A lecture is pending iff it has a video or original audio (or removed it) but not the
    final output."""

    return _has_source(files) and not _has(files, final_output())


async def scan_pending() -> list[tuple[str, str, str]]:
    """Walk the full tree for every pending lecture/recitation as (course, lecture, kind)."""

    tree = await asyncio.to_thread(db_client.get_tree)
    pending: list[tuple[str, str, str]] = []
    for course in tree:
        course_name = course["name"]
        for kind, key in (("lecture", "lectures"), ("recitation", "recitations")):
            for lec in course.get(key) or []:
                files = _mark_removed(
                    _with_source_audio(lec.get("files") or {}, lec),
                    lec.get("removed") or [],
                )
                if _lecture_pending(files):
                    pending.append((course_name, lec["name"], kind))
    return pending


def _busy(key: tuple[str, str, str]) -> bool:
    """True when a run owns this lecture's lock; a sweep's removal holding it does not count."""

    lock = _locks.get(key)
    return lock is not None and lock.locked() and key not in _removing


def _claim(key: tuple[str, str, str]) -> bool:
    """Take a lecture for a run about to wait on its lock: False when busy, else True, and from
    here on a second trigger finds it busy even while a sweep's removal still holds the lock."""

    if _busy(key):
        return False
    _removing.discard(key)
    return True


def enqueue(entry: QueueEntry, *, retry: bool = False) -> bool:
    """Add one lecture to the runner queue, starting the run when it is idle. False when the
    lecture is already queued, in flight, or owned by a concurrent trigger — nothing to add.
    A `full` entry deepens one waiting at `audio` in its place, which counts as added.
    Anything but the lecture's own auto retry supersedes a retry waiting for it."""

    global _head_arrival_refused, _head_wants_full
    if entry[:3] == _started and entry.depth == "full":
        _head_wants_full = True
    for i, queued in enumerate(_queue):
        if queued[:3] != entry[:3]:
            continue
        if entry[:3] == _started:
            _head_arrival_refused = (
                True  # _run_entry runs the head instead of skipping it
            )
            return False
        if entry.depth != "full" or queued.depth == "full":
            return False
        _queue[i] = entry
        return True
    if _skey(entry.course, entry.lecture, entry.kind) in _in_flight:
        return False
    if _busy(_lkey(entry.course, entry.lecture, entry.kind)):
        return False
    if not retry:
        _drop_retry(_skey(entry.course, entry.lecture, entry.kind))
    _queue.append(entry)
    if not _runner_status["running"]:
        # Flipped here rather than in run_all: the task only starts at the next await, so a burst
        # of arrivals in one callback would otherwise each start a drain of their own.
        # Counters reset here too, so a snapshot taken before the task starts is not last run's.
        _runner_status.update(running=True, done=0, total=1, last_error=None)
        _spawn(run_all())
    else:
        # Counted now, so "lecture N of M" grows the moment a lecture joins a live run.
        _runner_status["total"] += 1
    return True


def enqueue_arrival(course: str, lecture: str, kind: str) -> str:
    """Act on a source (video or original audio) that just landed on disk. AUTO_RUN is the ceiling: `off` drops the arrival,
    `audio` stops at audio.mp3, `full` runs the whole pipeline. A run already on the lecture was reading the
    replaced source: it drops its output, then a pipeline starts over and a lone step comes back here."""

    if _busy(_lkey(course, lecture, kind)):
        _superseded.add(_skey(course, lecture, kind))
        return "queued"
    depth = settings.auto_run()
    if depth == "off":
        log.info(
            "source arrived for %s/%s (%s): AUTO_RUN=off, queuing nothing",
            course,
            lecture,
            kind,
        )
        return "off"
    if not enqueue(QueueEntry(course, lecture, kind, depth)):
        return "busy"
    db_client.notify("runner")
    return "queued"


def clear_provider_blocks() -> None:
    """Lift the run-scoped Gemini and Groq blocks so a user's run-all retries the provider — the
    user may have swapped keys since the block was set. Never called for an automatic arrival."""

    global _summarize_block, _transcribe_block
    _summarize_block = None
    _transcribe_block = None


def clear_drive_not_connected() -> None:
    """Drop every `drive_not_connected` record — a landed Drive token is what they were waiting on —
    and queue the lectures that held one for their upload."""

    cleared = [k for k, e in _errors.items() if e["code"] == "drive_not_connected"]
    for key in cleared:
        del _errors[key]
    # Assignments never join the runner queue.
    cleared = [k for k in cleared if not k.endswith(f"||{ASSIGNMENT_KIND}")]
    if cleared and settings.drive_enabled():
        # A task, not awaited: the consent thread waits on this call and the file checks are I/O.
        _spawn(_queue_drive_uploads(cleared))


async def _queue_drive_uploads(skeys: list[str]) -> None:
    """Run the lone `drive` step, one lecture at a time, for each whose summary.pdf is still on
    disk. Skips a lecture queued at depth `full` (its run reaches `drive`), in flight or locked."""

    for skey in skeys:
        course, lecture, kind = skey.split("||")
        try:
            files = await _fetch_files(course, lecture, kind)
            if not files["summary.pdf"]["exists"]:
                continue
            # Nothing awaits between this check and run_step taking the lock.
            if (
                any(
                    q[:3] == (course, lecture, kind) and q.depth == "full"
                    for q in _queue
                )
                or skey in _in_flight
                or _busy(_lkey(course, lecture, kind))
            ):
                continue
            await run_step(course, lecture, kind, "drive")
        except Exception:
            log.exception("drive upload after reconnect failed for %s", skey)


def move_to_front(course: str, lecture: str, kind: str) -> str:
    """Make a queued lecture the runner's next one, keeping its entry and depth. Returns 'moved',
    or 'not_queued' when it is not waiting in the queue (in flight counts as not queued)."""

    key = (course, lecture, kind)
    index = next((i for i, q in enumerate(_queue) if q[:3] == key), None)
    if index is None or key == _started:
        return "not_queued"  # a head entry run_all has begun is starting, not waiting
    # Behind a started head, which stays at index 0 until its first step begins.
    front = 1 if _started is not None and _queue[0][:3] == _started else 0
    if index > front:
        _queue.insert(front, _queue.pop(index))
        db_client.notify("runner")
    return "moved"


async def _fetch_files(course: str, lecture: str, kind: str) -> dict:
    """Build a {filename: {exists}} mapping for one lecture via parallel HEAD calls."""

    names = [
        "video.mp4",
        "audio.mp3",
        "transcript.txt",
        "summary.md",
        "summary.pdf",
        "drive_url.txt",
    ]
    results = await asyncio.gather(
        *[
            asyncio.to_thread(db_client.file_exists, course, lecture, kind, name)
            for name in names
        ]
    )
    files = {
        name: {"exists": exists} for name, exists in zip(names, results, strict=True)
    }
    if not results[0]:
        source = await asyncio.to_thread(
            db_client.get_source_audio, course, lecture, kind
        )
        if source is not None:
            files[SOURCE_AUDIO] = {
                "exists": True,
                "name": f"source_audio.{source['ext']}",
            }
    no_source = not results[0] and not _has(files, SOURCE_AUDIO)
    if not results[1] and (no_source or results[2]):
        # audio.mp3 gone and either no source on disk (the tree says whether an audio source was
        # removed) or the transcript kept (the tree's `removed` names the gone files).
        files = await asyncio.to_thread(_apply_tree_node, files, course, lecture, kind)
    return files


def _apply_tree_node(files: dict, course: str, lecture: str, kind: str) -> dict:
    """A files map with the tree's `removed` names and audio-source flag for one lecture applied."""

    key = "recitations" if kind == "recitation" else "lectures"
    for node in db_client.get_tree():
        if node.get("name") == course:
            for lec in node.get(key) or []:
                if lec.get("name") == lecture:
                    if not _has(files, SOURCE_AUDIO):
                        files = _with_source_audio(files, lec)
                    return _mark_removed(files, lec.get("removed") or [])
    return files


# ---- Async step/pipeline runners ----


def _drop_handover() -> bool:
    """Clear run_all's held finished lecture out of _in_flight; True iff an entry was removed."""

    global _handover
    key, _handover = _handover, None
    return key is not None and _in_flight.pop(key, None) is not None


def _with_notices(fn, course: str, lecture: str, kind: str, *args, **opts) -> dict:
    """Run an executor in a worker thread with Gemini model fallbacks noticed for this lecture."""

    with notices.record_fallbacks(
        NOTICE_SCOPE, course=course, lecture=lecture, kind=kind
    ):
        return fn(course, lecture, *args, **opts)


async def _call_step(
    course: str, lecture: str, kind: str, step: str, *, fresh: bool = False
) -> dict:
    """Run one executor in a worker thread so the event loop stays free during blocking I/O."""

    opts = {"fresh": True} if fresh else {}
    if kind == ASSIGNMENT_KIND:
        return await asyncio.to_thread(
            _with_notices,
            _ASSIGNMENT_EXECUTORS[step],
            course,
            lecture,
            kind,
            **opts,
        )
    return await asyncio.to_thread(
        _with_notices, _EXECUTORS[step], course, lecture, kind, kind, **opts
    )


async def _run_step_unlocked(
    course: str,
    lecture: str,
    kind: str,
    step: str,
    *,
    keep_in_flight: bool = False,
    fresh: bool = False,
    origin: str = "step",
) -> dict:
    """Run one step once; returns the executor's result. The caller holds the lecture's lock.
    keep_in_flight leaves the end-of-step clear to it; `origin` ("step"|"pipeline") is what a retry replays."""

    global _summarize_block, _transcribe_block
    skey = _skey(course, lecture, kind)
    _drop_handover()  # the held lecture leaves in the same notify this one arrives in
    _unqueue((course, lecture, kind))  # queue -> in flight in one synchronous block
    _in_flight[skey] = {
        "course": course,
        "lecture": lecture,
        "kind": kind,
        "step": step,
        "started_at": _now_iso(),
    }
    _errors.pop(skey, None)  # clear any stale error from a previous attempt
    if step == "summarize":
        # Any summarize attempt re-tests Gemini's quota: drop every quota record and lift the
        # run's stop, so lectures still queued retry; a fresh hit re-sets both below. A record
        # with a waiting retry stays, so its countdown and cancel remain visible.
        for key in [
            k
            for k, e in _errors.items()
            if e["code"] in _GEMINI_QUOTA_CODES and "retry" not in e
        ]:
            del _errors[key]
        _summarize_block = None
    elif step == "transcribe":
        # Likewise for Groq: a transcribe attempt re-tests the rate limit.
        for key in [k for k, e in _errors.items() if e["code"] in _GROQ_LIMIT_CODES]:
            del _errors[key]
        _transcribe_block = None
    # tree too: a keep_in_flight step before this one wrote without a notify of its own.
    db_client.notify("runner", "tree")

    result = await _call_step(course, lecture, kind, step, fresh=fresh)

    if skey in _superseded:
        # Done or failed, it is the old source's outcome: the lock's holder drops it and starts over.
        _attempts.pop(skey, None)
        if not keep_in_flight:
            _in_flight.pop(skey, None)
            db_client.notify("runner", "tree")
        return {"status": "superseded"}
    if result["status"] == "done":
        _attempts.pop(skey, None)
        if not keep_in_flight:
            _in_flight.pop(skey, None)
            db_client.notify("runner", "tree")
        return result
    else:  # error
        msg = result.get("message") or result.get("status") or "unknown error"
        params = result.get("params") or {}
        # Belt and braces: an assignment run is manual, so no run-all waits on its quota.
        if result.get("daily_quota") and kind != ASSIGNMENT_KIND:
            _summarize_block = {"message": msg, "params": params}
        if result.get("groq_limit"):
            _transcribe_block = {"message": msg, "params": params}
        _errors[skey] = _error_record(step, msg, code=result.get("code"), params=params)
        # ERROR becomes a Sentry event; a provider's availability or the user's setup is not ours to report.
        level = (
            logging.WARNING
            if _is_condition(step, result.get("code"), params)
            else logging.ERROR
        )
        # One Sentry issue per (step, code): the shared template alone would merge every failure.
        with sentry_sdk.new_scope() as scope:
            scope.fingerprint = ["pipeline-step-failed", step, _errors[skey]["code"]]
            log.log(
                level, "%s/%s (%s) step %s failed: %s", course, lecture, kind, step, msg
            )
        _schedule_retry(course, lecture, kind, step, origin)
        if not keep_in_flight:
            _in_flight.pop(skey, None)
            db_client.notify("runner", "tree")
        return result


def _delete_derived(course: str, lecture: str, kind: str) -> None:
    for name in dict.fromkeys(_DERIVED_FILES):
        db_client.delete_file(course, lecture, kind, name)
    db_client.delete_figures(course, lecture, kind)


async def _drop_old_run(course: str, lecture: str, kind: str) -> bool:
    """Delete what a superseded run made from the old source. False, with the error recorded, when a
    file could not go: starting over beside it would pass the old source's text off as the new one's."""

    skey = _skey(course, lecture, kind)
    log.info(
        "%s/%s (%s): a new source arrived mid-run, dropping the old one's output",
        course,
        lecture,
        kind,
    )
    try:
        await asyncio.to_thread(_delete_derived, course, lecture, kind)
    except Exception as e:
        failed = _failed(e)
        _errors[skey] = _error_record(
            "audio",
            failed["message"],
            code=failed.get("code"),
            params=failed.get("params"),
        )
        log.warning("%s/%s (%s): old output not dropped: %s", course, lecture, kind, e)
        db_client.notify("runner", "tree")
        return False
    _superseded.discard(skey)
    _errors.pop(skey, None)
    db_client.notify("runner", "tree")
    return True


async def _run_figures_unlocked(course: str, lecture: str, kind: str) -> None:
    """The `figures` step, then pdf and drive when the summary changed and their outputs exist,
    under one in-flight entry. The caller holds the lock."""

    skey = _skey(course, lecture, kind)
    try:
        result = await _run_step_unlocked(
            course, lecture, kind, "figures", keep_in_flight=True
        )
        if result["status"] != "done" or not result.get("changed"):
            return
        exists = lambda name: asyncio.to_thread(
            db_client.file_exists, course, lecture, kind, name
        )
        if not await exists("summary.pdf"):
            return
        result = await _run_step_unlocked(
            course, lecture, kind, "pdf", keep_in_flight=True
        )
        if (
            result["status"] == "done"
            and settings.drive_enabled()
            and await exists("drive_url.txt")
        ):
            await _run_step_unlocked(
                course, lecture, kind, "drive", keep_in_flight=True
            )
    finally:
        if _in_flight.pop(skey, None) is not None:
            db_client.notify("runner", "tree")


async def _run_pipeline_unlocked(
    course: str,
    lecture: str,
    kind: str,
    *,
    honor_block: bool = False,
    hand_over: bool = False,
) -> bool:
    """Advance a lecture through its remaining steps; True iff it stopped early on the
    run-scoped summarize or transcribe block. Unsafe: the caller must hold this lecture's lock."""

    global _handover
    skey = _skey(course, lecture, kind)
    held = False
    figures_failed = None
    # The lecture stays in _in_flight from its first step to here, so /status never shows
    # it idle between steps; this finally clears it unless hand_over leaves it to the next one.
    try:
        while True:
            files = await _fetch_files(course, lecture, kind)
            materials_only = False
            if not _has_source(files) and not _present(files, "audio.mp3"):
                materials = await asyncio.to_thread(
                    db_client.list_materials, course, lecture, kind
                )
                materials_only = is_materials_only(files, materials)
            # Nothing awaits from here to the step's start, so an arrival is seen here or by the step.
            if skey in _superseded:
                figures_failed = None
                if not await _drop_old_run(course, lecture, kind):
                    return False
                continue
            step = next_step(files, materials_only)
            if step is None:
                held = hand_over and skey in _in_flight
                if held:
                    _handover = skey
                return False
            block = {
                "summarize": _summarize_block,
                "transcribe": _transcribe_block,
            }.get(step)
            if honor_block and block is not None:
                # Same record as the lecture that hit the limit, so this one doesn't look pending.
                _errors[skey] = _error_record(
                    step,
                    block["message"],
                    code="gemini_quota_blocked"
                    if step == "summarize"
                    else "groq_rate_limit_blocked",
                    params=block["params"],
                    blocked=True,
                )
                _drop_handover()
                _in_flight.pop(skey, None)
                db_client.notify("runner", "tree")
                log.info(
                    "%s/%s (%s): %s blocked (%s), stopping here",
                    course,
                    lecture,
                    kind,
                    step,
                    "Gemini daily quota" if step == "summarize" else "Groq rate limit",
                )
                return True
            result = await _run_step_unlocked(
                course, lecture, kind, step, keep_in_flight=True, origin="pipeline"
            )
            if result["status"] == "superseded":
                continue
            if result["status"] == "done" and step == "summarize":
                figures_failed = result.get("figures_failed")
            if skey in _errors:
                return False  # a step error halts the whole pipeline for this lecture
    finally:
        _arm_figures_retry(course, lecture, kind, figures_failed)
        # No notify when nothing ran: run_all's per-lecture pings must not burst (PIPELINE.md).
        if not held and _in_flight.pop(skey, None) is not None:
            db_client.notify("runner", "tree")


async def run_step(
    course: str, lecture: str, kind: str, step: str, *, fresh: bool = False
) -> None:
    """Acquire the per-lecture lock, then run one step to completion (blocking the caller).
    `fresh` (pdf only) deletes the old summary.pdf under the lock before the render. A step whose source
    was replaced meanwhile is dropped, and the new source handled as an arrival."""

    skey = _skey(course, lecture, kind)
    restart = False
    async with _locks.setdefault(_lkey(course, lecture, kind), asyncio.Lock()):
        # Left by an earlier run whose files could not go; only a first step has its input after the drop.
        if skey in _superseded:
            restart = await _drop_old_run(course, lecture, kind)
            if restart and step in ("audio", "prepare"):
                restart = False
            else:
                step = None
        if step == "figures":
            await _run_figures_unlocked(course, lecture, kind)
        elif step is not None:
            result = await _run_step_unlocked(course, lecture, kind, step, fresh=fresh)
            if step == "summarize" and result["status"] == "done":
                _arm_figures_retry(course, lecture, kind, result.get("figures_failed"))
        # Skipped while superseded: stale output would justify removing the new source.
        if kind != ASSIGNMENT_KIND and skey not in _superseded:
            await asyncio.to_thread(auto_remove, course, lecture, kind)
        if step is not None and skey in _superseded:
            restart = await _drop_old_run(course, lecture, kind)
    if restart:
        enqueue_arrival(course, lecture, kind)


async def run_pipeline_for(
    course: str,
    lecture: str,
    kind: str,
    *,
    honor_block: bool = False,
    hand_over: bool = False,
) -> bool:
    """Acquire the per-lecture lock, then advance the lecture through all remaining steps.
    Returns True iff it stopped early on a run-scoped block (run_all only)."""

    skey = _skey(course, lecture, kind)
    async with _locks.setdefault(_lkey(course, lecture, kind), asyncio.Lock()):
        while True:
            blocked = await _run_pipeline_unlocked(
                course, lecture, kind, honor_block=honor_block, hand_over=hand_over
            )
            # Skipped while superseded: stale output would justify removing the new source.
            if skey not in _superseded:
                await asyncio.to_thread(auto_remove, course, lecture, kind)
            if skey not in _superseded:
                return blocked
            if not await _drop_old_run(course, lecture, kind):
                return False


def try_run_step(
    course: str,
    lecture: str,
    kind: str,
    step: str,
    *,
    fresh: bool = False,
    retry: bool = False,
) -> str:
    """Fire-and-forget run_step if the lecture isn't already locked, pulling it out of the
    runner queue. Returns 'busy' or 'started'; 'busy' touches no file. A manual run supersedes
    the lecture's waiting auto retry."""

    if not _claim(_lkey(course, lecture, kind)):
        return "busy"
    if not retry:
        _drop_retry(_skey(course, lecture, kind))
    _queue[:] = [q for q in _queue if q[:3] != (course, lecture, kind)]
    _spawn(run_step(course, lecture, kind, step, fresh=fresh))
    return "started"


def try_run_assignment_step(
    course: str,
    assignment: str,
    step: str,
    *,
    fresh: bool = False,
    retry: bool = False,
) -> str:
    """Fire-and-forget one assignment step if its lock is free. Returns 'busy' or 'started'; it
    never joins the runner queue, and no run-all or AUTO_RUN pass starts one."""

    key = _lkey(course, assignment, ASSIGNMENT_KIND)
    if not _claim(key):
        return "busy"
    if not retry:
        _drop_retry(_skey(course, assignment, ASSIGNMENT_KIND))
    _spawn(run_step(course, assignment, ASSIGNMENT_KIND, step, fresh=fresh))
    return "started"


def try_run_pipeline(course: str, lecture: str, kind: str) -> str:
    """Fire-and-forget run_pipeline_for if the lecture isn't already locked, pulling it out of
    the runner queue. Returns 'busy' or 'started'. Supersedes the lecture's waiting auto retry."""

    if not _claim(_lkey(course, lecture, kind)):
        return "busy"
    _drop_retry(_skey(course, lecture, kind))
    _queue[:] = [q for q in _queue if q[:3] != (course, lecture, kind)]
    _spawn(run_pipeline_for(course, lecture, kind))
    return "started"


# ---- Auto-remove ----

# `audio` is the user's "the audio" whether the lecture came from a video or an original audio,
# so it takes the original audio too (SOURCE_AUDIO resolves to its `source_audio.<ext>` name).
_REMOVE_TARGETS = {
    "video": ["video.mp4"],
    "audio": ["video.mp4", SOURCE_AUDIO, "audio.mp3"],
}
_REMOVE_CONDITION = {"pdf": "summary.pdf", "drive": "drive_url.txt"}


def _remove_rule() -> tuple[list[str], str] | None:
    """The live rule as (files it deletes, output that must exist), or None when it removes nothing.
    `drive` with Drive switched off removes nothing: drive_url.txt can never arrive to justify it."""

    mode, after = settings.auto_remove(), settings.auto_remove_after()
    if mode == "off" or after is None:
        return None
    if after == "drive" and not settings.drive_enabled():
        return None
    return _REMOVE_TARGETS[mode], _REMOVE_CONDITION[after]


def removal_targets(files: dict) -> list[str]:
    """The files the live rule deletes from a lecture with this files map: those on disk, once
    the rule's output exists."""

    rule = _remove_rule()
    if rule is None:
        return []
    targets, condition = rule
    if not _has(files, condition):
        return []
    return [files[name].get("name", name) for name in targets if _has(files, name)]


def auto_remove(course: str, lecture: str, kind: str) -> str:
    """Apply the live rule to one lecture; the caller holds its lock. Returns removed, none, locked
    or failed and never raises: a failed removal is a warning, never the run's outcome."""

    rule = _remove_rule()
    if rule is None:
        return "none"
    targets, condition = rule
    try:
        files = {
            name: {"exists": db_client.file_exists(course, lecture, kind, name)}
            for name in [condition, *targets]
            if name != SOURCE_AUDIO
        }
        if SOURCE_AUDIO in targets:
            source = db_client.get_source_audio(course, lecture, kind)
            if source is not None:
                files[SOURCE_AUDIO] = {
                    "exists": True,
                    "name": f"source_audio.{source['ext']}",
                }
        names = removal_targets(files)
        if not names:
            return "none"
        db_client.remove_files(course, lecture, kind, names)
    except Exception as e:
        locked = isinstance(e, db_client.DbClientError) and e.code == "file_locked"
        log.warning(
            "%s/%s (%s): auto-remove %s: %s",
            course,
            lecture,
            kind,
            "skipped, a file is open elsewhere" if locked else "failed",
            e,
        )
        return "locked" if locked else "failed"
    log.info("%s/%s (%s): auto-removed %s", course, lecture, kind, ", ".join(names))
    return "removed"


async def apply_auto_remove() -> dict:
    """Apply the live rule to every lecture and recitation in the tree.
    A lecture mid-run is deferred: the hook at the end of its run applies the rule then."""

    counts = {"removed": 0, "locked": 0, "deferred": 0, "failed": 0}
    if _remove_rule() is None:
        return counts
    tree = await asyncio.to_thread(db_client.get_tree)
    for node in tree:
        for kind, key in (("lecture", "lectures"), ("recitation", "recitations")):
            for lec in node.get(key) or []:
                if not removal_targets(_with_source_audio(lec.get("files") or {}, lec)):
                    continue
                lkey = _lkey(node["name"], lec["name"], kind)
                lock = _locks.setdefault(lkey, asyncio.Lock())
                if (
                    lock.locked()
                    or _skey(node["name"], lec["name"], kind) in _superseded
                ):
                    counts["deferred"] += 1
                    continue
                # A free lock is taken without yielding, so nothing starts in between; _removing
                # makes every trigger that arrives meanwhile wait behind it rather than skip it.
                async with lock:
                    _removing.add(lkey)
                    try:
                        outcome = await asyncio.to_thread(
                            auto_remove, node["name"], lec["name"], kind
                        )
                    finally:
                        _removing.discard(lkey)
                if outcome in counts:
                    counts[outcome] += 1
    return counts


# ---- Runner orchestration ----


async def _nothing_to_run(entry: QueueEntry) -> tuple[bool, dict]:
    """True when the lecture has no video.mp4, original audio or audio.mp3 (each on disk or
    removed) and no attached materials; also returns the files map read."""

    files = await _fetch_files(entry.course, entry.lecture, entry.kind)
    if _has_source(files) or _present(files, "audio.mp3"):
        return False, files
    materials = await asyncio.to_thread(
        db_client.list_materials, entry.course, entry.lecture, entry.kind
    )
    return not is_materials_only(files, materials), files


async def pipeline_refusal(course: str, lecture: str, kind: str) -> dict | None:
    """The `missing_prerequisite` failure body when a full run has nothing to start from (the
    `_nothing_to_run` test), else None."""

    empty, _ = await _nothing_to_run(QueueEntry(course, lecture, kind, "full"))
    if not empty:
        return None
    return _missing_prerequisite(
        "video.mp4 is required — run download first", "video.mp4", "download"
    )


async def _run_entry(entry: QueueEntry) -> bool:
    """Run one queue entry as far as its depth allows; True iff a full run stopped early on the
    run-scoped block. An entry with nothing to run is skipped, as is an `audio` one already done."""

    empty, files = await _nothing_to_run(entry)
    # A manual run that took the entry during the check owns the lecture now; the queue never re-runs it.
    if not any(q is entry for q in _queue):
        return False
    # No await from this read to the skip taking effect in run_all, so an arrival refused during
    # the check above is seen here and the entry runs; one after it finds no key refused.
    if empty and not _head_arrival_refused:
        log.info(
            "skipping %s/%s (%s): nothing to run at its turn",
            entry.course,
            entry.lecture,
            entry.kind,
        )
        return False
    if entry.depth == "audio":
        step = next_step(files)
        if step in ("audio", "prepare"):
            await run_step(entry.course, entry.lecture, entry.kind, step)
        skey = _skey(entry.course, entry.lecture, entry.kind)
        if not _head_wants_full or skey in _errors:
            return False
    return await run_pipeline_for(
        entry.course, entry.lecture, entry.kind, honor_block=True, hand_over=True
    )


async def run_all() -> dict:
    """Drain the runner queue sequentially until it is empty, so a lecture enqueued mid-run joins
    this run instead of racing it. The caller enqueues; this never re-scans."""

    global _summarize_block, _transcribe_block
    global _started, _head_arrival_refused, _head_wants_full
    log.info(
        "run_all starting with %d queued lecture(s): %s",
        len(_queue),
        ", ".join(f"{e.course}/{e.lecture} ({e.kind}, {e.depth})" for e in _queue),
    )
    _summarize_block = None
    _transcribe_block = None
    blocked_count = 0
    _runner_status["running"] = True
    _runner_status["done"] = 0
    _runner_status["total"] = len(_queue)
    _runner_status["last_error"] = None
    # No notify: with _in_flight still empty these burst, and their parallel refreshes
    # can reorder and overwrite the fresher snapshot. Same for the per-lecture done below.
    try:
        while _queue:
            # Recomputed before the head is taken, so a lecture a manual run pulled out stops
            # being counted; the head is read, not popped, and is still counted until its step.
            _runner_status["total"] = _runner_status["done"] + len(_queue)
            entry = _queue[0]
            course, lecture, kind = entry.course, entry.lecture, entry.kind
            _started = (course, lecture, kind)
            _head_arrival_refused = False
            _head_wants_full = False
            log.info(
                "=== starting pipeline %d/%d: %s/%s (%s) at depth %s ===",
                _runner_status["done"] + 1,
                _runner_status["total"],
                course,
                lecture,
                kind,
                entry.depth,
            )
            if not _claim(_lkey(course, lecture, kind)):
                # Skip if a concurrent trigger (e.g. a manual step run) already owns this lecture.
                log.info(
                    "lecture %s/%s (%s) already in flight, skipping",
                    course,
                    lecture,
                    kind,
                )
                _drop_entry(entry)
                _started = None
                dropped = _drop_handover()  # its last step wrote without a notify
                _runner_status["done"] += 1
                db_client.notify(*(("runner", "tree") if dropped else ("runner",)))
                continue
            try:
                if await _run_entry(entry):
                    blocked_count += 1
            except Exception as e:
                log.exception("pipeline crashed for %s/%s: %s", course, lecture, e)
                # The crash is logged in full above; a blocked app file hides its OS text.
                code, params = (
                    ("app_files_blocked", {})
                    if app_files_blocked(e)
                    else (
                        "run_crashed",
                        {"course": course, "lecture": lecture, "detail": str(e)},
                    )
                )
                _runner_status["last_error"] = {
                    "message": f"{course}/{lecture}: {e}",
                    "code": code,
                    "params": params,
                }
            # An entry that reached no step (a skip, an audio one already done) is still queued;
            # it leaves in the same pass as done, and that departure needs a notify.
            left_queued = any(q is entry for q in _queue)
            _drop_entry(entry)
            _started = None
            _runner_status["done"] += 1
            # One notify covers the entry leaving and, if it started no step, the held lecture too.
            dropped = _handover != _skey(course, lecture, kind) and _drop_handover()
            if dropped or left_queued:
                db_client.notify("runner", "tree")
        blocked = (
            f", {blocked_count} stopped on a Gemini daily quota or Groq rate limit"
            if blocked_count
            else ""
        )
        log.info(
            "run_all completed: %d/%d done%s, last_error=%s",
            _runner_status["done"],
            _runner_status["total"],
            blocked,
            _runner_status["last_error"],
        )
        return {"status": "completed", **get_status()}
    finally:
        if _started is not None:
            _unqueue(_started)
            _started = None
        _runner_status["running"] = False
        _summarize_block = None
        _transcribe_block = None
        _drop_handover()
        db_client.notify("runner", "tree")
