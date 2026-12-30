"""A merge's Gemini summary: its joined-Markdown snapshot → summary.md → summary.pdf → Drive, as a
manual run with auto retry. See docs/PIPELINE.md#merged-summary."""

import asyncio
import logging
import tempfile
from pathlib import Path

from pipeline import summary_settings
from pipeline.summarize import summarize_merged
from pipeline.to_pdf import convert_to_pdf
from pipeline.upload_to_drive import upload_to_drive
from services import db_client, notices, settings
from services.errors import CONDITION_CODES, CodedError, own_fields
from services.job_engine import JobEngine, error_record, now_iso

from course import merged

log = logging.getLogger("merged_summary")

KIND = "merged_summary"
STEPS = ("summarize", "pdf", "drive")
# Step → the timing.db operation its in-flight `size` is measured for.
OPERATIONS = {"summarize": "merged_summarize", "pdf": "pdf", "drive": "drive"}
_NOTICE_SCOPE = "pipeline"  # the scope GET /status returns notices for


def skey(course: str, name: str) -> str:
    return f"{course}||{name}||{KIND}"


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


def try_start(course: str, name: str, *, retry: bool = False) -> str:
    """Fire-and-forget one summary run unless that (course, name) is waiting or running."""

    entry = {
        "course": course,
        "lecture": name,
        "kind": KIND,
        "step": STEPS[0],
        "steps": _live_steps(),
        "operation": OPERATIONS[STEPS[0]],
        "started_at": now_iso(),
        "waiting": True,
        "size": None,
    }
    if not engine.begin(skey(course, name), entry, retry=retry):
        return "busy"
    engine.spawn(_run(course, name))
    return "started"


def _replay(entry: dict) -> bool:
    return try_start(entry["course"], entry["name"], retry=True) == "started"


engine = JobEngine(_replay)


def _live_steps() -> list[str]:
    return [s for s in STEPS if s != "drive" or settings.drive_enabled()]


async def _run(course: str, name: str) -> None:
    key = skey(course, name)
    try:
        # The course's merge lock: a re-merge cannot land mid-summary, so `summary_stale` stays honest.
        async with merged.engine.lock(course):
            record = engine.live[key]
            record.update(waiting=False, steps=_live_steps(), started_at=now_iso())
            db_client.notify("runner")
            try:
                await asyncio.to_thread(_summarize, course, name, record)
                engine.errors.pop(key, None)
                engine.attempts.pop(key, None)
            except Exception as e:
                step = record["step"]
                engine.errors[key] = _error_record(step, e)
                engine.schedule_retry(
                    key, retryable=step == "summarize", course=course, name=name
                )
    finally:
        engine.finish(key)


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
    return error_record(step, str(e), code=code, params=params)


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

    prompt = summary_settings.load(course)
    _enter(record, "summarize", len(snapshot.encode("utf-8")))
    with notices.record_fallbacks(
        _NOTICE_SCOPE, course=course, lecture=name, kind=KIND
    ):
        text = summarize_merged(snapshot, len(entry.get("parts") or []), prompt)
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
