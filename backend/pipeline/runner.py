"""Per-lecture execution engine: step executors, in-flight tracking, orchestration.
All pipeline state, logic and scheduling lives here. See docs/PIPELINE.md."""

import asyncio
import logging
from typing import NamedTuple

import sentry_sdk
from course import assignment_text
from course import merged as course_merged
from course import merged_summary as course_merged_summary
from course import runner as course_runner
from services import db_client, notices, settings
from services.errors import (
    CONDITION_CODES,
    GEMINI_QUOTA_CODES,
    GROQ_LIMIT_CODES,
    app_files_blocked,
)
from services.job_engine import JobEngine, error_record, now_iso

from pipeline import assignment_docs, executors, step_rules
from pipeline.transcribe import PARTIAL_META, PARTIAL_TXT

log = logging.getLogger("runner")

# run_all's finished lecture, left in engine.live so /status never reads empty between lectures;
# the next step start replaces it in the same update, and run_all clears it when nothing does.
_handover: str | None = None
# The `scope` of notices.recent() that GET /status returns.
NOTICE_SCOPE = "pipeline"
_runner_status: dict = {"running": False, "total": 0, "done": 0, "last_error": None}
# Run-scoped; the {message, params} of Gemini's DAILY quota error that blocked summarize, reset
# by run_all. Every lecture it then stops carries the same facts as the one that hit the limit.
_summarize_block: dict | None = None
# Same shape for Groq's rate limit, which stops run_all before it transcribes further lectures.
_transcribe_block: dict | None = None

# The steps that call Gemini, the only ones auto retry re-runs. `figures` runs only on request or
# retry: it is in no step list, so no pipeline or run-all reaches it.
_GEMINI_STEPS = frozenset({"summarize", "intuition", "solution", "figures"})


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
# in _queue until _run_step_unlocked puts it in engine.live, so /status never shows it in neither.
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
    *step_rules.STEP_OUTPUT.values(),
    executors.ORIGINAL_SUMMARY_FILE,
    PARTIAL_TXT,
    PARTIAL_META,
)


def _unqueue(key: tuple[str, str, str]) -> None:
    """Drop every queue entry for this lecture; the run's own entry leaves with no await between
    this and the engine.live write that follows."""

    _queue[:] = [q for q in _queue if q[:3] != key]


def _drop_entry(entry: QueueEntry) -> None:
    """Drop this queue entry only, never a later entry that arrived for the same lecture."""

    _queue[:] = [q for q in _queue if q is not entry]


def _lkey(course: str, lecture: str, kind: str) -> tuple[str, str, str]:
    """Tuple key into engine.locks — the dict holds Lock objects, not serialisable data."""

    return (course, lecture, kind)


def _skey(course: str, lecture: str, kind: str) -> str:
    """String key into engine.live and engine.errors; appears verbatim in /status output."""

    return f"{course}||{lecture}||{kind}"


def get_status() -> dict:
    """Snapshot of all live state; returned verbatim by GET /status."""

    return {
        "runner": dict(_runner_status),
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
        not engine.errors
        and not course_merged.engine.errors
        and not course_merged_summary.engine.errors
        and not assignment_text.engine.errors
    ):
        return
    # A record written while the tree is fetched postdates it, so only earlier ones may go.
    before = dict(engine.errors)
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
    live_courses = {c["name"] for c in tree}
    course_gone = lambda key, _record: key.split("||", 1)[0] not in live_courses
    gone_lectures = engine.prune_errors(before, lambda skey, _record: skey not in live)
    _superseded.difference_update(gone_lectures)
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


# ---- Gemini auto retry (docs/PIPELINE.md#auto-retry) ----


def _replay(entry: dict) -> bool:
    """Start a waiting retry's original request through the normal entry point: `origin` "pipeline" for a
    pipeline or queue run, "step" for a lone step. False when the lecture is busy."""

    course, lecture, kind = entry["course"], entry["lecture"], entry["kind"]
    if entry["origin"] == "pipeline":
        started = enqueue(QueueEntry(course, lecture, kind, "full"), retry=True)
    elif kind == assignment_docs.ASSIGNMENT_KIND:
        started = (
            try_run_assignment_step(course, lecture, entry["step"], retry=True)
            == "started"
        )
    else:
        started = (
            try_run_step(course, lecture, kind, entry["step"], retry=True) == "started"
        )
    if not started:
        log.info(
            "%s/%s (%s): retry skipped, the lecture is busy", course, lecture, kind
        )
    return started


# Entries and errors by skey, locks by lkey, one per lecture or assignment. An entry leaves at a pipeline's
# end (run_all: at the handover) or a lone step's; an error is dropped when that lecture next starts a step.
engine = JobEngine(_replay)


def _schedule_retry(
    course: str, lecture: str, kind: str, step: str, origin: str
) -> None:
    """Arm the auto retry of a failure just recorded; `origin` ("step"|"pipeline") is what it replays."""

    engine.schedule_retry(
        _skey(course, lecture, kind),
        retryable=step in _GEMINI_STEPS,
        course=course,
        lecture=lecture,
        kind=kind,
        step=step,
        origin=origin,
    )


def _arm_figures_retry(
    course: str, lecture: str, kind: str, failed: dict | None
) -> None:
    """Once a run that left `.figures_pending` has finished its steps, record the box failure as a
    `figures` error and arm its retry; a run that ended on another error keeps that one."""

    skey = _skey(course, lecture, kind)
    if failed is None or skey in engine.errors:
        return
    engine.errors[skey] = error_record(
        "figures", failed["message"], code=failed["code"], params=failed["params"]
    )
    _schedule_retry(course, lecture, kind, "figures", "step")
    db_client.notify("runner", "tree")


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


def _busy(key: tuple[str, str, str]) -> bool:
    """True when a run owns this lecture's lock; a sweep's removal holding it does not count."""

    return engine.lock(key).locked() and key not in _removing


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
    if _skey(entry.course, entry.lecture, entry.kind) in engine.live:
        return False
    if _busy(_lkey(entry.course, entry.lecture, entry.kind)):
        return False
    if not retry:
        engine.drop_retry(_skey(entry.course, entry.lecture, entry.kind))
    _queue.append(entry)
    if not _runner_status["running"]:
        # Flipped here rather than in run_all: the task only starts at the next await, so a burst
        # of arrivals in one callback would otherwise each start a drain of their own.
        # Counters reset here too, so a snapshot taken before the task starts is not last run's.
        _runner_status.update(running=True, done=0, total=1, last_error=None)
        engine.spawn(run_all())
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

    cleared = [
        k for k, e in engine.errors.items() if e["code"] == "drive_not_connected"
    ]
    for key in cleared:
        del engine.errors[key]
    # Assignments never join the runner queue.
    cleared = [
        k for k in cleared if not k.endswith(f"||{assignment_docs.ASSIGNMENT_KIND}")
    ]
    if cleared and settings.drive_enabled():
        # A task, not awaited: the consent thread waits on this call and the file checks are I/O.
        engine.spawn(_queue_drive_uploads(cleared))


async def _queue_drive_uploads(skeys: list[str]) -> None:
    """Run the lone `drive` step, one lecture at a time, for each whose summary.pdf is still on
    disk. Skips a lecture queued at depth `full` (its run reaches `drive`), in flight or locked."""

    for skey in skeys:
        course, lecture, kind = skey.split("||")
        try:
            files = await step_rules.fetch_files(course, lecture, kind)
            if not files["summary.pdf"]["exists"]:
                continue
            # Nothing awaits between this check and run_step taking the lock.
            if (
                any(
                    q[:3] == (course, lecture, kind) and q.depth == "full"
                    for q in _queue
                )
                or skey in engine.live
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


# ---- Async step/pipeline runners ----


def _drop_handover() -> bool:
    """Clear run_all's held finished lecture out of engine.live; True iff an entry was removed."""

    global _handover
    key, _handover = _handover, None
    return key is not None and engine.live.pop(key, None) is not None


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
    if kind == assignment_docs.ASSIGNMENT_KIND:
        return await asyncio.to_thread(
            _with_notices,
            assignment_docs.EXECUTORS[step],
            course,
            lecture,
            kind,
            **opts,
        )
    return await asyncio.to_thread(
        _with_notices, executors.EXECUTORS[step], course, lecture, kind, kind, **opts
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
    keep_in_flight leaves the end-of-step clear to it; `origin` is `_schedule_retry`'s."""

    global _summarize_block, _transcribe_block
    skey = _skey(course, lecture, kind)
    _drop_handover()  # the held lecture leaves in the same notify this one arrives in
    _unqueue((course, lecture, kind))  # queue -> in flight in one synchronous block
    engine.live[skey] = {
        "course": course,
        "lecture": lecture,
        "kind": kind,
        "step": step,
        "started_at": now_iso(),
    }
    engine.errors.pop(skey, None)  # clear any stale error from a previous attempt
    if step == "summarize":
        # Any summarize attempt re-tests Gemini's quota: drop every quota record and lift the
        # run's stop, so lectures still queued retry; a fresh hit re-sets both below. A record
        # with a waiting retry stays, so its countdown and cancel remain visible.
        for key in [
            k
            for k, e in engine.errors.items()
            if e["code"] in GEMINI_QUOTA_CODES and "retry" not in e
        ]:
            del engine.errors[key]
        _summarize_block = None
    elif step == "transcribe":
        # Likewise for Groq: a transcribe attempt re-tests the rate limit.
        for key in [
            k for k, e in engine.errors.items() if e["code"] in GROQ_LIMIT_CODES
        ]:
            del engine.errors[key]
        _transcribe_block = None
    # tree too: a keep_in_flight step before this one wrote without a notify of its own.
    db_client.notify("runner", "tree")

    result = await _call_step(course, lecture, kind, step, fresh=fresh)

    if skey in _superseded:
        # Done or failed, it is the old source's outcome: the lock's holder drops it and starts over.
        engine.attempts.pop(skey, None)
        if not keep_in_flight:
            engine.finish(skey)
        return {"status": "superseded"}
    if result["status"] == "done":
        engine.attempts.pop(skey, None)
        if not keep_in_flight:
            engine.finish(skey)
        return result
    else:  # error
        msg = result.get("message") or result.get("status") or "unknown error"
        params = result.get("params") or {}
        # Belt and braces: an assignment run is manual, so no run-all waits on its quota.
        if result.get("daily_quota") and kind != assignment_docs.ASSIGNMENT_KIND:
            _summarize_block = {"message": msg, "params": params}
        if result.get("groq_limit"):
            _transcribe_block = {"message": msg, "params": params}
        engine.errors[skey] = error_record(
            step, msg, code=result.get("code"), params=params
        )
        # ERROR becomes a Sentry event; a provider's availability or the user's setup is not ours to report.
        level = (
            logging.WARNING
            if _is_condition(step, result.get("code"), params)
            else logging.ERROR
        )
        # One Sentry issue per (step, code): the shared template alone would merge every failure.
        with sentry_sdk.new_scope() as scope:
            scope.fingerprint = [
                "pipeline-step-failed",
                step,
                engine.errors[skey]["code"],
            ]
            log.log(
                level, "%s/%s (%s) step %s failed: %s", course, lecture, kind, step, msg
            )
        _schedule_retry(course, lecture, kind, step, origin)
        if not keep_in_flight:
            engine.finish(skey)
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
        failed = executors.error_result(e)
        engine.errors[skey] = error_record(
            "audio",
            failed["message"],
            code=failed.get("code"),
            params=failed.get("params"),
        )
        log.warning("%s/%s (%s): old output not dropped: %s", course, lecture, kind, e)
        db_client.notify("runner", "tree")
        return False
    _superseded.discard(skey)
    engine.errors.pop(skey, None)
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
        if engine.live.pop(skey, None) is not None:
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
    # The lecture stays in engine.live from its first step to here, so /status never shows
    # it idle between steps; this finally clears it unless hand_over leaves it to the next one.
    try:
        while True:
            files = await step_rules.fetch_files(course, lecture, kind)
            materials_only = False
            if not step_rules.has_source(files) and not step_rules.present(
                files, "audio.mp3"
            ):
                materials = await asyncio.to_thread(
                    db_client.list_materials, course, lecture, kind
                )
                materials_only = step_rules.is_materials_only(files, materials)
            # Nothing awaits from here to the step's start, so an arrival is seen here or by the step.
            if skey in _superseded:
                figures_failed = None
                if not await _drop_old_run(course, lecture, kind):
                    return False
                continue
            step = step_rules.next_step(files, materials_only)
            if step is None:
                held = hand_over and skey in engine.live
                if held:
                    _handover = skey
                return False
            block = {
                "summarize": _summarize_block,
                "transcribe": _transcribe_block,
            }.get(step)
            if honor_block and block is not None:
                # Same record as the lecture that hit the limit, so this one doesn't look pending.
                engine.errors[skey] = error_record(
                    step,
                    block["message"],
                    code="gemini_quota_blocked"
                    if step == "summarize"
                    else "groq_rate_limit_blocked",
                    params=block["params"],
                    blocked=True,
                )
                _drop_handover()
                engine.finish(skey)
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
            if skey in engine.errors:
                return False  # a step error halts the whole pipeline for this lecture
    finally:
        _arm_figures_retry(course, lecture, kind, figures_failed)
        # No notify when nothing ran: run_all's per-lecture pings must not burst (PIPELINE.md).
        if not held and engine.live.pop(skey, None) is not None:
            db_client.notify("runner", "tree")


async def run_step(
    course: str, lecture: str, kind: str, step: str, *, fresh: bool = False
) -> None:
    """Acquire the per-lecture lock, then run one step to completion (blocking the caller).
    `fresh` (pdf only) deletes the old summary.pdf under the lock before the render. A step whose source
    was replaced meanwhile is dropped, and the new source handled as an arrival."""

    skey = _skey(course, lecture, kind)
    restart = False
    async with engine.lock(_lkey(course, lecture, kind)):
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
        if kind != assignment_docs.ASSIGNMENT_KIND and skey not in _superseded:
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
    async with engine.lock(_lkey(course, lecture, kind)):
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
        engine.drop_retry(_skey(course, lecture, kind))
    _queue[:] = [q for q in _queue if q[:3] != (course, lecture, kind)]
    engine.spawn(run_step(course, lecture, kind, step, fresh=fresh))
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

    key = _lkey(course, assignment, assignment_docs.ASSIGNMENT_KIND)
    if not _claim(key):
        return "busy"
    if not retry:
        engine.drop_retry(_skey(course, assignment, assignment_docs.ASSIGNMENT_KIND))
    engine.spawn(
        run_step(course, assignment, assignment_docs.ASSIGNMENT_KIND, step, fresh=fresh)
    )
    return "started"


def try_run_pipeline(course: str, lecture: str, kind: str) -> str:
    """Fire-and-forget run_pipeline_for if the lecture isn't already locked, pulling it out of
    the runner queue. Returns 'busy' or 'started'. Supersedes the lecture's waiting auto retry."""

    if not _claim(_lkey(course, lecture, kind)):
        return "busy"
    engine.drop_retry(_skey(course, lecture, kind))
    _queue[:] = [q for q in _queue if q[:3] != (course, lecture, kind)]
    engine.spawn(run_pipeline_for(course, lecture, kind))
    return "started"


# ---- Auto-remove ----

# `audio` is the user's "the audio" whether the lecture came from a video or an original audio,
# so it takes the original audio too (step_rules.SOURCE_AUDIO resolves to its `source_audio.<ext>` name).
_REMOVE_TARGETS = {
    "video": ["video.mp4"],
    "audio": ["video.mp4", step_rules.SOURCE_AUDIO, "audio.mp3"],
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
    if not step_rules.has(files, condition):
        return []
    return [
        files[name].get("name", name) for name in targets if step_rules.has(files, name)
    ]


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
            if name != step_rules.SOURCE_AUDIO
        }
        if step_rules.SOURCE_AUDIO in targets:
            source = db_client.get_source_audio(course, lecture, kind)
            if source is not None:
                files[step_rules.SOURCE_AUDIO] = {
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
                if not removal_targets(
                    step_rules.with_source_audio(lec.get("files") or {}, lec)
                ):
                    continue
                lkey = _lkey(node["name"], lec["name"], kind)
                lock = engine.lock(lkey)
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

    files = await step_rules.fetch_files(entry.course, entry.lecture, entry.kind)
    if step_rules.has_source(files) or step_rules.present(files, "audio.mp3"):
        return False, files
    materials = await asyncio.to_thread(
        db_client.list_materials, entry.course, entry.lecture, entry.kind
    )
    return not step_rules.is_materials_only(files, materials), files


async def pipeline_refusal(course: str, lecture: str, kind: str) -> dict | None:
    """The `missing_prerequisite` failure body when a full run has nothing to start from (the
    `_nothing_to_run` test), else None."""

    empty, _ = await _nothing_to_run(QueueEntry(course, lecture, kind, "full"))
    if not empty:
        return None
    return executors.missing_prerequisite(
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
        step = step_rules.next_step(files)
        if step in ("audio", "prepare"):
            await run_step(entry.course, entry.lecture, entry.kind, step)
        skey = _skey(entry.course, entry.lecture, entry.kind)
        if not _head_wants_full or skey in engine.errors:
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
    # No notify: with engine.live still empty these burst, and their parallel refreshes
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
