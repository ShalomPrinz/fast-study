"""One lecture's (or assignment's) run under its lock: a lone step, or a pipeline through every remaining
step, with its errors, retries, run-wide provider blocks and a source replaced mid-run. See docs/PIPELINE.md."""

import asyncio
import logging

import sentry_sdk
from services import db_client, notices, settings
from services.errors import CONDITION_CODES, GEMINI_QUOTA_CODES, GROQ_LIMIT_CODES
from services.job_engine import error_record, now_iso

from pipeline import (
    assignment_docs,
    auto_remove,
    executors,
    run_state,
    step_rules,
    summary_try,
)
from pipeline.run_state import engine
from pipeline.transcribe import PARTIAL_META, PARTIAL_TXT

log = logging.getLogger("runner")

# The `scope` of notices.recent() that GET /status returns.
NOTICE_SCOPE = "pipeline"

# The steps that call Gemini, the only ones auto retry re-runs. `figures` runs only on request or
# retry: it is in no step list, so no pipeline or run-all reaches it.
_GEMINI_STEPS = frozenset({"summarize", "intuition", "solution", "figures"})
# Everything a step writes from the source; a run that was mid-step when the new one landed rewrote some.
_DERIVED_FILES = (
    *step_rules.STEP_OUTPUT.values(),
    executors.ORIGINAL_SUMMARY_FILE,
    PARTIAL_TXT,
    PARTIAL_META,
)


def _schedule_retry(
    course: str, lecture: str, kind: str, step: str, origin: str
) -> None:
    """Arm the auto retry of a failure just recorded; `origin` ("step"|"pipeline") is what it replays."""

    engine.schedule_retry(
        run_state.skey(course, lecture, kind),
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

    skey = run_state.skey(course, lecture, kind)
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


def _with_notices(fn, course: str, lecture: str, kind: str, *args, **opts) -> dict:
    """Run an executor in a worker thread with Gemini model fallbacks noticed for this lecture."""

    with notices.record_fallbacks(
        NOTICE_SCOPE, course=course, lecture=lecture, kind=kind
    ):
        return fn(course, lecture, *args, **opts)


async def _call_step(
    course: str,
    lecture: str,
    kind: str,
    step: str,
    *,
    fresh: bool = False,
    draft: executors.SummaryDraft | None = None,
) -> dict:
    """Run one executor in a worker thread so the event loop stays free during blocking I/O."""

    opts = {"fresh": True} if fresh else {"draft": draft} if draft else {}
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
    draft: executors.SummaryDraft | None = None,
    origin: str = "step",
) -> dict:
    """Run one step once; returns the executor's result. The caller holds the lecture's lock.
    keep_in_flight leaves the end-of-step clear to it; `origin` is `_schedule_retry`'s."""

    skey = run_state.skey(course, lecture, kind)
    # The held lecture leaves in the same notify this one arrives in, and this one goes from the queue
    # to in flight in one synchronous block.
    run_state.drop_handover()
    run_state.unqueue((course, lecture, kind))
    engine.live[skey] = {
        "course": course,
        "lecture": lecture,
        "kind": kind,
        "step": step,
        "started_at": now_iso(),
    }
    engine.errors.pop(skey, None)  # clear any stale error from a previous attempt
    if step == "summarize" and draft is None:
        # Any summarize attempt re-tests Gemini's quota: drop every quota record and lift the
        # run's stop, so lectures still queued retry; a fresh hit re-sets both below. A record
        # with a waiting retry stays, so its countdown and cancel remain visible.
        for key in [
            k
            for k, e in engine.errors.items()
            if e["code"] in GEMINI_QUOTA_CODES and "retry" not in e
        ]:
            del engine.errors[key]
        run_state.summarize_block = None
    elif step == "transcribe":
        # Likewise for Groq: a transcribe attempt re-tests the rate limit.
        for key in [
            k for k, e in engine.errors.items() if e["code"] in GROQ_LIMIT_CODES
        ]:
            del engine.errors[key]
        run_state.transcribe_block = None
    # tree too: a keep_in_flight step before this one wrote without a notify of its own.
    db_client.notify("runner", "tree")

    result = await _call_step(course, lecture, kind, step, fresh=fresh, draft=draft)

    if skey in run_state.superseded:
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
            run_state.summarize_block = {"message": msg, "params": params}
        if result.get("groq_limit"):
            run_state.transcribe_block = {"message": msg, "params": params}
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

    skey = run_state.skey(course, lecture, kind)
    log.info(
        "%s/%s (%s): a new source arrived mid-run, dropping the old one's output",
        course,
        lecture,
        kind,
    )
    engine.drop_retry(skey)  # armed for the old source's failure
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
    run_state.superseded.discard(skey)
    engine.errors.pop(skey, None)
    db_client.notify("runner", "tree")
    return True


async def _refresh_outputs(
    course: str, lecture: str, kind: str, *, fresh: bool = False
) -> None:
    """Re-run pdf, then drive, each only where its output already exists, after summary.md changed.
    The caller holds the lock and clears the in-flight entry."""

    exists = lambda name: asyncio.to_thread(
        db_client.file_exists, course, lecture, kind, name
    )
    if not await exists("summary.pdf"):
        return
    result = await _run_step_unlocked(
        course, lecture, kind, "pdf", keep_in_flight=True, fresh=fresh
    )
    if (
        result["status"] == "done"
        and settings.drive_enabled()
        and await exists("drive_url.txt")
    ):
        await _run_step_unlocked(course, lecture, kind, "drive", keep_in_flight=True)


async def _run_figures_unlocked(course: str, lecture: str, kind: str) -> None:
    """The `figures` step, then pdf and drive when the summary changed and their outputs exist,
    under one in-flight entry. The caller holds the lock."""

    skey = run_state.skey(course, lecture, kind)
    try:
        result = await _run_step_unlocked(
            course, lecture, kind, "figures", keep_in_flight=True
        )
        if result["status"] == "done" and result.get("changed"):
            await _refresh_outputs(course, lecture, kind)
    finally:
        if engine.live.pop(skey, None) is not None:
            db_client.notify("runner", "tree")


async def _run_replace_unlocked(
    course: str, lecture: str, kind: str, draft: executors.SummaryDraft
) -> None:
    """Store a test summary as the lecture's own, then refresh its pdf and drive copy, under one
    in-flight entry. The test summary is kept until it is stored. The caller holds the lock."""

    skey = run_state.skey(course, lecture, kind)
    figures_failed = None
    try:
        result = await _run_step_unlocked(
            course, lecture, kind, "summarize", keep_in_flight=True, draft=draft
        )
        if result["status"] != "done":
            return
        figures_failed = result.get("figures_failed")
        summary_try.forget(course, lecture, kind, draft)
        # `fresh`: a failed render must not leave the old summary's PDF beside the new text.
        await _refresh_outputs(course, lecture, kind, fresh=True)
    finally:
        _arm_figures_retry(course, lecture, kind, figures_failed)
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

    skey = run_state.skey(course, lecture, kind)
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
            if skey in run_state.superseded:
                figures_failed = None
                if not await _drop_old_run(course, lecture, kind):
                    return False
                continue
            step = step_rules.next_step(files, materials_only)
            if step is None:
                held = hand_over and skey in engine.live
                if held:
                    run_state.handover = skey
                return False
            block = {
                "summarize": run_state.summarize_block,
                "transcribe": run_state.transcribe_block,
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
                run_state.drop_handover()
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


async def run_lone_step(
    course: str,
    lecture: str,
    kind: str,
    step: str,
    *,
    fresh: bool = False,
    draft: executors.SummaryDraft | None = None,
) -> bool:
    """Acquire the per-lecture lock, then run one step to completion (blocking the caller).
    `fresh` (pdf only) deletes the old summary.pdf under the lock before the render; `draft` (summarize
    only) is stored in place of a Gemini call and its outputs refreshed. A step whose source
    was replaced meanwhile is dropped; True iff the caller must now handle the new source as an arrival."""

    skey = run_state.skey(course, lecture, kind)
    restart = False
    async with engine.lock(run_state.lkey(course, lecture, kind)):
        # Left by an earlier run whose files could not go; only a first step has its input after the drop.
        if skey in run_state.superseded:
            restart = await _drop_old_run(course, lecture, kind)
            if restart and step in ("audio", "prepare"):
                restart = False
            else:
                step = None
        if step == "figures":
            await _run_figures_unlocked(course, lecture, kind)
        elif step is not None and draft is not None:
            await _run_replace_unlocked(course, lecture, kind, draft)
        elif step is not None:
            result = await _run_step_unlocked(course, lecture, kind, step, fresh=fresh)
            if step == "summarize" and result["status"] == "done":
                _arm_figures_retry(course, lecture, kind, result.get("figures_failed"))
        # Skipped while superseded: stale output would justify removing the new source.
        if kind != assignment_docs.ASSIGNMENT_KIND and skey not in run_state.superseded:
            await asyncio.to_thread(auto_remove.auto_remove, course, lecture, kind)
        if step is not None and skey in run_state.superseded:
            restart = await _drop_old_run(course, lecture, kind)
    return restart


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

    skey = run_state.skey(course, lecture, kind)
    async with engine.lock(run_state.lkey(course, lecture, kind)):
        while True:
            blocked = await _run_pipeline_unlocked(
                course, lecture, kind, honor_block=honor_block, hand_over=hand_over
            )
            # Skipped while superseded: stale output would justify removing the new source.
            if skey not in run_state.superseded:
                await asyncio.to_thread(auto_remove.auto_remove, course, lecture, kind)
            if skey not in run_state.superseded:
                return blocked
            if not await _drop_old_run(course, lecture, kind):
                return False
