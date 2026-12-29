"""A test summary of one lecture under today's prompt settings, held in memory beside the current summary
until the user replaces that with it or drops it. See docs/PIPELINE.md#trying-the-prompt."""

import asyncio
import logging
from dataclasses import dataclass

from services import db_client, notices
from services.errors import CONDITION_CODES, own_fields
from services.job_engine import JobEngine, error_record, now_iso

from pipeline import executors
from pipeline.executors import SummaryDraft
from pipeline.run_state import skey

log = logging.getLogger("summary_try")

_NOTICE_SCOPE = "pipeline"  # the scope GET /status returns notices for


@dataclass(frozen=True)
class Try:
    draft: SummaryDraft
    # None when the render failed; the text can still be read and taken.
    pdf: bytes | None


# Its own engine: a try takes no lecture lock and is no step, so it never shows in /status.
engine = JobEngine()
tries: dict[str, Try] = {}


def try_start(course: str, lecture: str, kind: str) -> str:
    """Fire-and-forget one test summary, dropping the lecture's last one. 'busy' or 'started'."""

    key = skey(course, lecture, kind)
    entry = {"started_at": now_iso()}
    if not engine.begin(key, entry):
        return "busy"
    tries.pop(key, None)
    engine.spawn(_run(key, entry, course, lecture, kind))
    return "started"


async def _run(key: str, entry: dict, course: str, lecture: str, kind: str) -> None:
    result, error = None, None
    try:
        result = await asyncio.to_thread(_make, course, lecture, kind)
    except Exception as e:
        error = _error_record(e)
    # Dropped meanwhile, a new try possibly running in its place: the outcome is nobody's.
    if engine.live.get(key) is not entry:
        return
    if error is None:
        tries[key] = result
    else:
        engine.errors[key] = error
    engine.finish(key)


def _make(course: str, lecture: str, kind: str) -> Try:
    """Blocking body: write the summary as the summarize step would, then render it."""

    with notices.record_fallbacks(
        _NOTICE_SCOPE, course=course, lecture=lecture, kind=kind
    ):
        draft = executors.write_draft(course, lecture, kind)
    try:
        pdf = executors.render_draft(draft)
    except Exception as e:
        log.warning("test summary not rendered: %s", e)
        pdf = None
    return Try(draft, pdf)


def _error_record(e: Exception) -> dict:
    fields = own_fields(e)
    if fields is None:
        log.error("test summary failed", exc_info=e)
    elif fields[0] in CONDITION_CODES or fields[0] == "empty_file":
        log.warning("test summary failed: %s", e)
    else:
        log.error("test summary failed: %s", e)
    code, params = fields or ("unknown_error", {})
    return error_record("summarize", str(e), code=code, params=params)


def state(course: str, lecture: str, kind: str) -> dict:
    """Where the lecture's test summary stands, in the API's shape."""

    key = skey(course, lecture, kind)
    running, error, done = engine.live.get(key), engine.errors.get(key), tries.get(key)
    status = "running" if running else "error" if error else "done" if done else "none"
    return {
        "status": status,
        "started_at": running["started_at"] if running else None,
        "content": done.draft.text if done else None,
        "has_pdf": bool(done and done.pdf),
        "error": error,
    }


def drop(course: str, lecture: str, kind: str) -> None:
    """Forget the lecture's test summary; a run still going is left to end unheard."""

    key = skey(course, lecture, kind)
    dropped = [store.pop(key, None) for store in (engine.live, engine.errors, tries)]
    if any(dropped):
        db_client.notify("runner")


def forget(course: str, lecture: str, kind: str, draft: SummaryDraft) -> None:
    """Drop the test summary that `draft` came from, unless a newer one took its place."""

    key = skey(course, lecture, kind)
    if key in tries and tries[key].draft is draft:
        del tries[key]


def outcomes() -> dict[str, Try | dict]:
    """Every try that ended, by lecture: its result or its error."""

    return {**tries, **engine.errors}


def prune(before: dict[str, Try | dict], lectures: set[str]) -> None:
    """Drop the ended tries of lectures that are gone, or a lecture later given that name would show one as
    its own. `before` is `outcomes()` when the tree behind `lectures` was read; a newer one stays."""

    for key, outcome in before.items():
        for store in (tries, engine.errors):
            if key not in lectures and store.get(key) is outcome:
                del store[key]
