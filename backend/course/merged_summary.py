"""A merge's Gemini summary: its joined-Markdown snapshot → summary.md → summary.pdf → Drive, as a
manual run with its own in-flight/error store and auto retry. See docs/PIPELINE.md#merged-summary."""

import asyncio
import logging
import tempfile
from datetime import datetime, timezone
from pathlib import Path

from pipeline.summarize import summarize_merged
from pipeline.to_pdf import convert_to_pdf
from pipeline.upload_to_drive import upload_to_drive
from services import auto_retry, db_client, notices, settings
from services.errors import CONDITION_CODES, CodedError, own_fields

from course import merged

log = logging.getLogger("merged_summary")

KIND = "merged_summary"
STEPS = ("summarize", "pdf", "drive")
# Step → the timing.db operation its in-flight `size` is measured for.
OPERATIONS = {"summarize": "merged_summarize", "pdf": "pdf", "drive": "drive"}
_NOTICE_SCOPE = "pipeline"  # the scope GET /status returns notices for

_in_flight: dict[str, dict] = {}
_errors: dict[str, dict] = {}
_retries: dict[
    str, dict
] = {}  # skey → {name, attempt, handle}; its field also rides the error as `retry`
_attempts: dict[str, int] = {}
_tasks: set[asyncio.Task] = set()


def skey(course: str, name: str) -> str:
    return f"{course}||{name}||{KIND}"


def in_flight() -> list[dict]:
    return [dict(r, steps=list(r["steps"])) for r in _in_flight.values()]


def errors() -> dict[str, dict]:
    return dict(_errors)


def prune_errors(before: dict[str, dict], live_courses: set[str]) -> bool:
    """Drop the errors in `before` whose course left the tree; True iff one went."""

    removed = False
    for key, record in before.items():
        if (
            key.split("||", 1)[0] not in live_courses
            and key not in _in_flight
            and _errors.get(key) is record
        ):
            _drop_retry(key)
            del _errors[key]
            removed = True
    return removed


def validate(course: str, name: str) -> str:
    """Refuse a request with no merge (404 `merged_not_found`) or no snapshot (409
    `merged_snapshot_missing`); return the stored name. Blocking (database calls)."""

    try:
        found = db_client.get_merged(course, name)
    except db_client.DbClientError as e:
        if e.code in ("course_not_found", "name_has_no_legal_characters"):
            raise merged.Refused(
                404 if e.code == "course_not_found" else 400, str(e), e.code, **e.params
            ) from e
        raise
    entry = found["entry"]
    if entry is None:
        raise merged.Refused(
            404, f"no merged PDF {name}", "merged_not_found", name=found["name"]
        )
    if not entry.get("has_markdown"):
        raise merged.Refused(
            409,
            f"merged PDF {found['name']} has no Markdown snapshot — merge it again",
            "merged_snapshot_missing",
            title=entry.get("title") or found["name"],
        )
    return found["name"]


def try_start(course: str, name: str) -> str:
    """Fire-and-forget one summary run unless that (course, name) is waiting or running."""

    key = skey(course, name)
    if key in _in_flight:
        return "busy"
    _drop_retry(key)
    _errors.pop(key, None)  # a re-run's failure must not look like the old one
    _in_flight[key] = {
        "course": course,
        "lecture": name,
        "kind": KIND,
        "step": STEPS[0],
        "steps": _live_steps(),
        "operation": OPERATIONS[STEPS[0]],
        "started_at": datetime.now(timezone.utc).isoformat(),
        "waiting": True,
        "size": None,
    }
    db_client.notify("runner")
    _spawn(_run(course, name))
    return "started"


def _live_steps() -> list[str]:
    return [s for s in STEPS if s != "drive" or settings.drive_enabled()]


def _spawn(coro) -> None:
    task = asyncio.create_task(coro)
    _tasks.add(task)
    task.add_done_callback(_tasks.discard)


async def _run(course: str, name: str) -> None:
    key = skey(course, name)
    try:
        # The course's merge lock: a re-merge cannot land mid-summary, so `summary_stale` stays honest.
        async with merged.lock(course):
            record = _in_flight[key]
            record["waiting"] = False
            record["steps"] = _live_steps()
            record["started_at"] = datetime.now(timezone.utc).isoformat()
            db_client.notify("runner")
            try:
                await asyncio.to_thread(_summarize, course, name, record)
                _errors.pop(key, None)
                _attempts.pop(key, None)
            except Exception as e:
                _errors[key] = _error_record(record["step"], e)
                _schedule_retry(course, name)
    finally:
        _in_flight.pop(key, None)
        db_client.notify("runner", "tree")


def _error_record(step: str, e: Exception) -> dict:
    fields = own_fields(e)
    if fields is None:
        log.error("merged summary failed at %s", step, exc_info=e)
        fields = ("unknown_error", {})
    elif fields[0] in CONDITION_CODES or fields[0] == "empty_file":
        log.warning("merged summary failed at %s: %s", step, e)
    else:
        log.error("merged summary failed at %s: %s", step, e)
    code, params = fields
    return {
        "step": step,
        "message": str(e),
        "code": code,
        "params": params,
        "provider": "gemini" if code == "gemini_quota_exhausted" else None,
        "blocked": False,
    }


def _enter(record: dict, step: str, size: int) -> None:
    """Make `step` the active one, sized in the bytes its timing operation is measured in."""

    record["step"], record["operation"], record["size"] = step, OPERATIONS[step], size
    db_client.notify("runner", "tree")  # the previous step wrote a file


def _summarize(course: str, name: str, record: dict) -> None:
    """Blocking body: summarize the snapshot, write summary.md, render and write the PDF, upload it."""

    entry = db_client.get_merged(course, name)["entry"]
    if entry is None:
        raise CodedError(f"no merged PDF {name}", "merged_not_found", name=name)
    title = entry.get("title") or name
    try:
        snapshot = db_client.get_merged_markdown(course, name)
    except db_client.DbClientError as e:
        if e.code != "file_not_found":
            raise
        raise CodedError(
            f"merged PDF {name} has no Markdown snapshot",
            "merged_snapshot_missing",
            title=title,
        ) from e

    _enter(record, "summarize", len(snapshot.encode("utf-8")))
    with notices.record_fallbacks(
        _NOTICE_SCOPE, course=course, lecture=name, kind=KIND
    ):
        text = summarize_merged(snapshot, len(entry.get("parts") or []))
    if not text.strip():
        raise CodedError(
            "summary.md is empty — Gemini returned no text",
            "empty_file",
            file="summary.md",
        )
    db_client.put_merged_summary_markdown(course, name, text)

    _enter(record, "pdf", len(text.encode("utf-8")))
    with tempfile.TemporaryDirectory() as tmp:
        md_path = Path(tmp) / "summary.md"
        md_path.write_text(text, encoding="utf-8")
        pdf_path, warning = convert_to_pdf(str(md_path))
        pdf = Path(pdf_path).read_bytes()
        db_client.put_merged_summary_pdf(course, name, pdf)
        # After the PDF, so a warning never exists without it; a clean render writes it empty.
        db_client.put_merged_summary_warning(course, name, warning or "")
        if "drive" in record["steps"]:
            _enter(record, "drive", len(pdf))
            url = upload_to_drive(str(pdf_path), course, f"{title} - summary.pdf")
            log.info("merged summary %s/%s uploaded to Drive: %s", course, name, url)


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


def _schedule_retry(course: str, name: str) -> None:
    """After a failure just recorded: arm the next retry if it is a transient Gemini one."""

    key = skey(course, name)
    record = _errors[key]
    nxt = (
        auto_retry.next_retry(_attempts.get(key, 0))
        if record["step"] == "summarize"
        and auto_retry.is_transient(record["code"], record["params"])
        else None
    )
    if nxt is None:
        _attempts.pop(key, None)
        return
    field, delay = nxt
    _retries[key] = {
        "course": course,
        "name": name,
        "attempt": field["attempt"],
        "handle": asyncio.get_running_loop().call_later(delay, _fire_retry, key),
    }
    record["retry"] = field


def _fire_retry(key: str) -> None:
    """Timer callback: start the run again; one already running keeps the plain error."""

    entry = _retries.pop(key, None)
    if entry is None:
        return
    record = _errors.get(key)
    if record is None:
        _attempts.pop(key, None)
        db_client.notify("runner")
        return
    attempt = entry["attempt"]
    if try_start(entry["course"], entry["name"]) == "started":
        _attempts[key] = attempt  # try_start dropped the old count and error
    db_client.notify("runner")


def cancel_retry(course: str, name: str) -> bool:
    """Cancel the waiting retry; the error stays. False when none waits."""

    dropped = _drop_retry(skey(course, name))
    if dropped:
        db_client.notify("runner")
    return dropped


def run_retry_now(course: str, name: str) -> bool:
    """Fire the waiting retry now, as if its timer elapsed. False when none waits."""

    key = skey(course, name)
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
