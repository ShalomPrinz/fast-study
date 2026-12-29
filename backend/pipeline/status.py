"""GET /status: one snapshot of every run a lecture, assignment, merge or file has in flight or failed, and
the prune that drops the errors of what left the tree. See docs/PIPELINE.md#execution-model."""

import asyncio

from course import assignment_text
from course import merged as course_merged
from course import merged_summary as course_merged_summary
from course import runner as course_runner
from services import db_client, notices

from pipeline import run_state, summary_try
from pipeline.lecture_run import NOTICE_SCOPE
from pipeline.run_state import engine


def get_status() -> dict:
    """Snapshot of all live state; returned verbatim by GET /status."""

    return {
        "runner": dict(run_state.runner_status),
        "in_flight": [
            *engine.in_flight(),
            *course_merged.engine.in_flight(),
            *course_merged_summary.engine.in_flight(),
            *assignment_text.engine.in_flight(),
        ],
        "errors": {
            **engine.errors,
            **course_merged.engine.errors,
            **course_merged_summary.engine.errors,
            **assignment_text.engine.errors,
        },
        "queue": [entry._asdict() for entry in run_state.queue],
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
    """Drop errors and test summaries whose lecture no longer exists: a rename or delete never reaches the runner.
    Any existing lecture keeps its error whatever files it has, since a step may run off any of them.
    Pings SSE when it removed something, so clients refetch a /status that was built before it."""

    if (
        not engine.errors
        and not course_merged.engine.errors
        and not course_merged_summary.engine.errors
        and not assignment_text.engine.errors
        and not summary_try.outcomes()
    ):
        return
    # A record written while the tree is fetched postdates it, so only earlier ones may go.
    before = dict(engine.errors)
    merged_before = dict(course_merged.engine.errors)
    summary_before = dict(course_merged_summary.engine.errors)
    text_before = dict(assignment_text.engine.errors)
    tries_before = summary_try.outcomes()
    try:
        tree = await asyncio.to_thread(db_client.get_tree)
    except Exception:
        return  # database unreachable: keep what we have rather than lose real failures
    live = {
        run_state.skey(c["name"], lec["name"], kind)
        for c in tree
        for kind, key in (("lecture", "lectures"), ("recitation", "recitations"))
        for lec in c.get(key) or []
    } | {
        run_state.skey(c["name"], a["name"], "assignment")
        for c in tree
        for a in c.get("assignments") or []
    }
    live_files = {
        (c["name"], a["name"], f["name"])
        for c in tree
        for a in c.get("assignments") or []
        for f in a.get("files") or []
    }
    live_courses = {c["name"] for c in tree}
    summary_try.prune(tries_before, live)
    course_gone = lambda key, _record: key.split("||", 1)[0] not in live_courses
    gone_lectures = engine.prune_errors(before, lambda skey, _record: skey not in live)
    run_state.superseded.difference_update(gone_lectures)
    removed = [
        *gone_lectures,
        *course_merged.engine.prune_errors(merged_before, course_gone),
        *course_merged_summary.engine.prune_errors(summary_before, course_gone),
        *assignment_text.engine.prune_errors(
            text_before,
            lambda _key, r: (r["course"], r["lecture"], r["file"]) not in live_files,
        ),
    ]
    if removed:
        db_client.notify("runner")
