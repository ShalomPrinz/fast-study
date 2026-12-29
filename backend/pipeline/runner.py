"""The runner's queue and its entry points: what an arrival, a manual trigger, Run-all or a fired retry
starts, and the drain that runs one lecture after another. See docs/PIPELINE.md#one-queue."""

import asyncio
import logging

from services import db_client, settings
from services.errors import app_files_blocked

from pipeline import (
    assignment_docs,
    executors,
    lecture_run,
    run_state,
    status,
    step_rules,
    summary_try,
)
from pipeline.run_state import QueueEntry, engine

log = logging.getLogger("runner")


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


engine.replay = _replay


def enqueue(entry: QueueEntry, *, retry: bool = False) -> bool:
    """Add one lecture to the runner queue, starting the run when it is idle. False when the
    lecture is already queued, in flight, or owned by a concurrent trigger — nothing to add.
    A `full` entry deepens one waiting at `audio` in its place, which counts as added.
    Anything but the lecture's own auto retry supersedes a retry waiting for it."""

    if entry[:3] == run_state.started and entry.depth == "full":
        run_state.head_wants_full = True
    for i, queued in enumerate(run_state.queue):
        if queued[:3] != entry[:3]:
            continue
        if entry[:3] == run_state.started:
            # _run_entry runs the head instead of skipping it.
            run_state.head_arrival_refused = True
            return False
        if entry.depth != "full" or queued.depth == "full":
            return False
        run_state.queue[i] = entry
        return True
    skey = run_state.skey(entry.course, entry.lecture, entry.kind)
    # A held `handover` entry is a finished run, still listed only for /status.
    if skey in engine.live and skey != run_state.handover:
        return False
    if run_state.busy(run_state.lkey(entry.course, entry.lecture, entry.kind)):
        return False
    if not retry:
        engine.drop_retry(skey)
    run_state.queue.append(entry)
    if not run_state.runner_status["running"]:
        # Flipped here rather than in run_all: the task only starts at the next await, so a burst
        # of arrivals in one callback would otherwise each start a drain of their own.
        # Counters reset here too, so a snapshot taken before the task starts is not last run's.
        run_state.runner_status.update(running=True, done=0, total=1, last_error=None)
        engine.spawn(run_all())
    else:
        # Counted now, so "lecture N of M" grows the moment a lecture joins a live run.
        run_state.runner_status["total"] += 1
    return True


def enqueue_arrival(course: str, lecture: str, kind: str) -> str:
    """Act on a source (video or original audio) that just landed on disk. AUTO_RUN is the ceiling: `off` drops the arrival,
    `audio` stops at audio.mp3, `full` runs the whole pipeline. A run already on the lecture was reading the
    replaced source: it drops its output, then a pipeline starts over and a lone step comes back here."""

    # It was written from the replaced source.
    summary_try.drop(course, lecture, kind)
    if run_state.busy(run_state.lkey(course, lecture, kind)):
        run_state.superseded.add(run_state.skey(course, lecture, kind))
        return "queued"
    depth = settings.auto_run()
    if depth == "off":
        log.info(
            "source arrived for %s/%s (%s): AUTO_RUN=off, queuing nothing",
            course,
            lecture,
            kind,
        )
        # `enqueue` drops it on the other depths; one left here would run on the new source.
        engine.cancel_retry(run_state.skey(course, lecture, kind))
        return "off"
    if not enqueue(QueueEntry(course, lecture, kind, depth)):
        return "busy"
    db_client.notify("runner")
    return "queued"


def clear_provider_blocks() -> None:
    """Lift the run-scoped Gemini and Groq blocks so a user's run-all retries the provider — the
    user may have swapped keys since the block was set. Never called for an automatic arrival."""

    run_state.summarize_block = None
    run_state.transcribe_block = None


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
                    for q in run_state.queue
                )
                or skey in engine.live
                or run_state.busy(run_state.lkey(course, lecture, kind))
            ):
                continue
            await run_step(course, lecture, kind, "drive")
        except Exception:
            log.exception("drive upload after reconnect failed for %s", skey)


def move_to_front(course: str, lecture: str, kind: str) -> str:
    """Make a queued lecture the runner's next one, keeping its entry and depth. Returns 'moved',
    or 'not_queued' when it is not waiting in the queue (in flight counts as not queued)."""

    key = (course, lecture, kind)
    index = next((i for i, q in enumerate(run_state.queue) if q[:3] == key), None)
    if index is None or key == run_state.started:
        return "not_queued"  # a head entry run_all has begun is starting, not waiting
    # Behind a started head, which stays at index 0 until its first step begins.
    front = (
        1
        if run_state.started is not None and run_state.queue[0][:3] == run_state.started
        else 0
    )
    if index > front:
        run_state.queue.insert(front, run_state.queue.pop(index))
        db_client.notify("runner")
    return "moved"


async def run_step(
    course: str,
    lecture: str,
    kind: str,
    step: str,
    *,
    fresh: bool = False,
    draft: executors.SummaryDraft | None = None,
) -> None:
    """Run one step under the lecture's lock, then handle a source that replaced the step's own as an arrival."""

    if await lecture_run.run_lone_step(
        course, lecture, kind, step, fresh=fresh, draft=draft
    ):
        enqueue_arrival(course, lecture, kind)


def _drop_old_error(course: str, lecture: str, kind: str) -> None:
    """Clear the last failure as a manual run is accepted, ahead of its first step: a client takes any error
    `/status` serves after that answer for the new run's own."""

    if engine.errors.pop(run_state.skey(course, lecture, kind), None) is not None:
        db_client.notify("runner")


def try_run_step(
    course: str,
    lecture: str,
    kind: str,
    step: str,
    *,
    fresh: bool = False,
    draft: executors.SummaryDraft | None = None,
    retry: bool = False,
) -> str:
    """Fire-and-forget run_step if the lecture isn't already locked, pulling it out of the
    runner queue. Returns 'busy' or 'started'; 'busy' touches no file. A manual run supersedes
    the lecture's waiting auto retry."""

    if not run_state.claim(run_state.lkey(course, lecture, kind)):
        return "busy"
    if not retry:
        engine.drop_retry(run_state.skey(course, lecture, kind))
        _drop_old_error(course, lecture, kind)
    run_state.unqueue((course, lecture, kind))
    engine.spawn(run_step(course, lecture, kind, step, fresh=fresh, draft=draft))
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

    key = run_state.lkey(course, assignment, assignment_docs.ASSIGNMENT_KIND)
    if not run_state.claim(key):
        return "busy"
    if not retry:
        engine.drop_retry(
            run_state.skey(course, assignment, assignment_docs.ASSIGNMENT_KIND)
        )
    engine.spawn(
        run_step(course, assignment, assignment_docs.ASSIGNMENT_KIND, step, fresh=fresh)
    )
    return "started"


def try_run_pipeline(course: str, lecture: str, kind: str) -> str:
    """Fire-and-forget the whole pipeline if the lecture isn't already locked, pulling it out of the
    runner queue. Returns 'busy' or 'started'. Supersedes the lecture's waiting auto retry."""

    if not run_state.claim(run_state.lkey(course, lecture, kind)):
        return "busy"
    engine.drop_retry(run_state.skey(course, lecture, kind))
    _drop_old_error(course, lecture, kind)
    run_state.unqueue((course, lecture, kind))
    engine.spawn(lecture_run.run_pipeline_for(course, lecture, kind))
    return "started"


# ---- The drain ----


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
    if not any(q is entry for q in run_state.queue):
        return False
    # No await from this read to the skip taking effect in run_all, so an arrival refused during
    # the check above is seen here and the entry runs; one after it finds no key refused.
    if empty and not run_state.head_arrival_refused:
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
        skey = run_state.skey(entry.course, entry.lecture, entry.kind)
        if not run_state.head_wants_full or skey in engine.errors:
            return False
    return await lecture_run.run_pipeline_for(
        entry.course, entry.lecture, entry.kind, honor_block=True, hand_over=True
    )


async def run_all() -> dict:
    """Drain the runner queue sequentially until it is empty, so a lecture enqueued mid-run joins
    this run instead of racing it. The caller enqueues; this never re-scans."""

    log.info(
        "run_all starting with %d queued lecture(s): %s",
        len(run_state.queue),
        ", ".join(
            f"{e.course}/{e.lecture} ({e.kind}, {e.depth})" for e in run_state.queue
        ),
    )
    run_state.summarize_block = None
    run_state.transcribe_block = None
    blocked_count = 0
    run_state.runner_status["running"] = True
    run_state.runner_status["done"] = 0
    run_state.runner_status["total"] = len(run_state.queue)
    run_state.runner_status["last_error"] = None
    # No notify: with engine.live still empty these burst, and their parallel refreshes
    # can reorder and overwrite the fresher snapshot. Same for the per-lecture done below.
    try:
        while run_state.queue:
            # Recomputed before the head is taken, so a lecture a manual run pulled out stops
            # being counted; the head is read, not popped, and is still counted until its step.
            run_state.runner_status["total"] = run_state.runner_status["done"] + len(
                run_state.queue
            )
            entry = run_state.queue[0]
            course, lecture, kind = entry.course, entry.lecture, entry.kind
            run_state.started = (course, lecture, kind)
            run_state.head_arrival_refused = False
            run_state.head_wants_full = False
            log.info(
                "=== starting pipeline %d/%d: %s/%s (%s) at depth %s ===",
                run_state.runner_status["done"] + 1,
                run_state.runner_status["total"],
                course,
                lecture,
                kind,
                entry.depth,
            )
            if not run_state.claim(run_state.lkey(course, lecture, kind)):
                # Skip if a concurrent trigger (e.g. a manual step run) already owns this lecture.
                log.info(
                    "lecture %s/%s (%s) already in flight, skipping",
                    course,
                    lecture,
                    kind,
                )
                run_state.drop_entry(entry)
                run_state.started = None
                # A held lecture's last step wrote without a notify.
                dropped = run_state.drop_handover()
                run_state.runner_status["done"] += 1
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
                run_state.runner_status["last_error"] = {
                    "message": f"{course}/{lecture}: {e}",
                    "code": code,
                    "params": params,
                }
            # An entry that reached no step (a skip, an audio one already done) is still queued;
            # it leaves in the same pass as done, and that departure needs a notify.
            left_queued = any(q is entry for q in run_state.queue)
            run_state.drop_entry(entry)
            run_state.started = None
            run_state.runner_status["done"] += 1
            # One notify covers the entry leaving and, if it started no step, the held lecture too.
            dropped = (
                run_state.handover != run_state.skey(course, lecture, kind)
                and run_state.drop_handover()
            )
            if dropped or left_queued:
                db_client.notify("runner", "tree")
        blocked = (
            f", {blocked_count} stopped on a Gemini daily quota or Groq rate limit"
            if blocked_count
            else ""
        )
        log.info(
            "run_all completed: %d/%d done%s, last_error=%s",
            run_state.runner_status["done"],
            run_state.runner_status["total"],
            blocked,
            run_state.runner_status["last_error"],
        )
        return {"status": "completed", **status.get_status()}
    finally:
        if run_state.started is not None:
            run_state.unqueue(run_state.started)
            run_state.started = None
        run_state.runner_status["running"] = False
        run_state.summarize_block = None
        run_state.transcribe_block = None
        run_state.drop_handover()
        db_client.notify("runner", "tree")
