import asyncio
import logging
import threading
from concurrent.futures import Future
from contextlib import asynccontextmanager
from typing import Literal

import runtime
import sentry_policy
import sentry_sdk
from backend_replies import (
    ArrivalQueued,
    AutoRemoveSweep,
    ConfigApplied,
    ConfigOptions,
    Done,
    DriveConsent,
    DriveStatus,
    ExtractorList,
    Failure,
    FileTextStarted,
    Health,
    KeyVerdict,
    MovedToFront,
    OverviewStatus,
    RetryCancelled,
    RetryFired,
    RunAllIdle,
    RunAllStarted,
    RunStarted,
    StatusReply,
    SummaryPrompt,
    SummarySectionAdded,
    SummaryTry,
    SupportedMaterials,
    TimingStats,
    ToolsReply,
    TreeCourse,
    answers,
)
from course import assignment_text, overview
from course import merged as course_merged
from course import merged_summary as course_merged_summary
from course import runner as course_runner
from fastapi import FastAPI, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from logging_setup import setup_logging
from pipeline import (
    auto_remove,
    executors,
    progress,
    run_state,
    runner,
    step_rules,
    summary_settings,
    summary_try,
)
from pipeline import status as pipeline_status
from pipeline.material_types import supported_extensions
from pipeline.run_state import QueueEntry
from pydantic import BaseModel, create_model
from sentry_sdk.integrations.google_genai import GoogleGenAIIntegration
from sentry_sdk.transport import HttpTransport
from services import db_client, google_auth, providers, settings
from services.errors import CodedError, error_fields, failure
from services.job import join_kill_on_close_job
from services.settings_schema import SETTINGS
from timing import get_stats, init_db, record
from tools import check_tools

setup_logging()
log = logging.getLogger("api")

# Before anything spawns, the tool probe included (docs/PIPELINE.md, Execution model).
join_kill_on_close_job()

# At import, after `runtime` loaded .env, so the dev uvicorn path and the frozen entry both init
# before the app exists; no DSN means no SDK at all.
if sentry_policy.enabled():
    # Off: it reports every 429 the pipeline retries and duplicates the step-failed log event.
    sentry_sdk.init(
        **sentry_policy.options("backend"),
        transport=sentry_policy.gated(HttpTransport),
        disabled_integrations=[GoogleGenAIIntegration()],
    )
    sentry_sdk.set_tags(sentry_policy.tags("backend"))

# Probed once per process, never per request: re-spawning three binaries per call costs more than
# the answer. A tool installed later is seen on the next launch.
TOOLS = ("ffmpeg", "pandoc", "tectonic")

# The dev port, and the fallback the packaged launcher gets when FASTSTUDY_PORT is unset. Read by
# `delivery/entry.py` too, so the frozen dispatcher and the `__main__` path below cannot diverge.
DEFAULT_PORT = 8000


def _probe_tools(probe: Future):
    """Run the tool probe off the startup path, log each unusable tool and settle `probe`."""

    try:
        status = check_tools(TOOLS)
    except Exception as e:
        probe.set_exception(e)
        raise
    for name, state in status.items():
        if state != "ok":
            log.error(f"{name} is {state['state']} — the steps that need it will fail")
    probe.set_result(status)


def _start_tool_probe() -> Future:
    """Start the probe on a daemon thread; the Future settles with {name: 'ok' | {code, state, params}}."""

    probe = Future()
    # Marked running so a cancelled /tools waiter cannot cancel it and poison every later call.
    probe.set_running_or_notify_cancel()
    threading.Thread(
        target=_probe_tools, args=(probe,), name="tool-probe", daemon=True
    ).start()
    return probe


# At import, so the dev uvicorn path, the frozen entry and TestClient all probe.
_tool_probe = _start_tool_probe()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """Notify once at boot so every backend-sourced view refetches.
    Carries `tree`: a step that died mid-pipeline may have written without a notify."""

    # Not awaited: lifespan startup gates the bind, and a down database would stall it for the timeout.
    asyncio.get_running_loop().run_in_executor(
        None, db_client.notify, "runner", "tree", "settings", "drive"
    )
    yield


app = FastAPI(lifespan=lifespan, responses={"default": {"model": Failure}})
init_db()

# Added first so the CORS middleware below ends up outside it.
runtime.install_secret_check(app)


@app.middleware("http")
async def answer_failures_as_json(request, call_next):
    """Answer an escaped exception with the same {error, code, params} body as every other
    failure — FastAPI's own 500 is plain text, which no client can parse. Inside CORS, so the
    browser is allowed to read it."""

    try:
        return await call_next(request)
    except db_client.DbClientError as e:
        log.exception("storage call failed on %s", request.url.path)
        return _error(failure(str(e), "storage_unavailable", detail=str(e)), 500)
    except Exception as e:
        log.exception("unhandled error on %s", request.url.path)
        code, params = error_fields(e, "internal_error")
        return _error(failure(str(e), code, **params), 500)


# CORS stays the LAST add_middleware call: Starlette makes the last-added middleware the outermost,
# and a 401 raised outside CORS carries no CORS headers, which the browser reports as a network error.
app.add_middleware(
    CORSMiddleware,
    # `app://bundle` is the packaged frontend's origin, exactly as Chromium sends it — no trailing
    # slash, unlike the same origin reported by Electron's permission-handler API. Never derive it.
    **runtime.cors_origins(["http://localhost:5173", "app://bundle"]),
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health", responses=answers(Health))
def health():
    """Liveness only, answered without waiting on anything: everything else sits behind the secret."""

    return {"status": "ok"}


@app.get("/tools", responses=answers(ToolsReply))
async def tools_status():
    """The startup tool probe's result, waiting for it to settle if it is still running."""

    return {"tools": await asyncio.wrap_future(_tool_probe)}


@app.get("/materials/supported", responses=answers(SupportedMaterials))
def materials_supported():
    """The material file extensions a summary can send to Gemini."""

    return {"extensions": supported_extensions()}


# Per step: the step that produces its input (`STEP_INPUT`), and the English prose for the fix (a step
# label, or for `prepare` the action phrase). The id is what the wire carries.
_STEP_CONFIG: dict[str, tuple[str, str]] = {
    "audio": ("download", "Download"),
    "prepare": ("prepare", "add the lecture's audio file"),
    "transcribe": ("audio", "Extract Audio"),
    "summarize": ("transcribe", "Transcribe"),
    "pdf": ("summarize", "Summarize"),
    "drive": ("pdf", "PDF"),
}


# 'recitation' routes files under a Recitations/ subdir; FastAPI answers any other value 422.
Kind = Literal["lecture", "recitation"]


def _error(body: dict, status: int):
    """Answer with a failure body ({error, code, params}) — the shape database/ answers with too."""

    return JSONResponse(body, status_code=status)


# The refusals from database/ that name something the user can fix rather than a storage outage.
# A route reading through db_client that can get one answers it by name (409) instead of letting the
# middleware call the storage unreachable; every other code re-raises, because the middleware only
# names failures it was given and never translates a peer code into the backend's vocabulary.
_USER_ACTIONABLE_STORAGE_CODES = frozenset({"data_root_not_configured"})


def _is_user_actionable(e: db_client.DbClientError) -> bool:
    """True when the storage refused for a reason the user can act on, not a failed call."""

    return e.code in _USER_ACTIONABLE_STORAGE_CODES


async def _run_figures(course: str, lecture: str, kind: str):
    """The `figures` step sits outside _STEP_CONFIG and enabled_steps: it needs only a summary.md,
    and works with SUMMARY_FIGURES off since the raw links are already in it."""

    ready = await asyncio.to_thread(
        runner.db_client.file_exists, course, lecture, kind, "summary.md"
    )
    if not ready:
        return _error(
            failure(
                "summary.md is required — run Summarize first",
                "missing_prerequisite",
                file="summary.md",
                step="summarize",
            ),
            409,
        )
    return {"status": runner.try_run_step(course, lecture, kind, "figures")}


@app.post(
    "/courses/{course}/lectures/{lecture}/run/{step}", responses=answers(RunStarted)
)
async def run_step(
    course: str,
    lecture: str,
    step: str,
    kind: Kind = Query("lecture"),
    fresh: bool = Query(False),
):
    if step == "figures":
        return await _run_figures(course, lecture, kind)
    if step not in _STEP_CONFIG:
        return _error(failure(f"Unknown step: {step}", "unknown_step", step=step), 404)
    if (step if step != "prepare" else "audio") not in step_rules.enabled_steps():
        return _error(
            failure(f"{step} is disabled in settings", "step_disabled", step=step), 409
        )

    # Each step depends on the previous step's output file.
    # Summarize also runs off materials alone when the lecture has no video.
    required_file = step_rules.STEP_INPUT[step]
    prev_step, prev_label = _STEP_CONFIG[step]
    if step == "summarize":
        ready = await asyncio.to_thread(
            executors.summarize_ready, course, lecture, kind
        )
    elif step == "prepare":
        ready = await asyncio.to_thread(
            runner.db_client.get_source_audio, course, lecture, kind
        )
    else:
        ready = await asyncio.to_thread(
            runner.db_client.file_exists, course, lecture, kind, required_file
        )
    if not ready:
        action = prev_label if step == "prepare" else f"run {prev_label}"
        return _error(
            failure(
                f"{required_file} is required — {action} first",
                "missing_prerequisite",
                file=required_file,
                step=prev_step,
            ),
            409,
        )
    # `fresh` means only "delete the old PDF first", so every other step ignores it.
    return {
        "status": runner.try_run_step(
            course, lecture, kind, step, fresh=fresh and step == "pdf"
        )
    }


# Per assignment step: the doc it writes, and whether it only re-renders that doc's PDF.
_ASSIGNMENT_STEPS: dict[str, tuple[str, bool]] = {
    "intuition": ("intuition", False),
    "solution": ("solution", False),
    "intuition_pdf": ("intuition", True),
    "solution_pdf": ("solution", True),
}


@app.post(
    "/courses/{course}/assignments/{assignment}/run/{step}",
    responses=answers(RunStarted),
)
async def run_assignment_step(
    course: str, assignment: str, step: str, fresh: bool = Query(False)
):
    if step not in _ASSIGNMENT_STEPS:
        return _error(failure(f"Unknown step: {step}", "unknown_step", step=step), 404)
    doc, pdf_only = _ASSIGNMENT_STEPS[step]
    if pdf_only:
        try:
            entry = await asyncio.to_thread(
                db_client.get_assignment, course, assignment
            )
        except db_client.DbClientError as e:
            if e.code != "lecture_not_found":
                raise
            return _error(failure(str(e), e.code, **e.params), 404)
        if not (entry.get("docs") or {}).get(doc):
            return _error(
                failure(
                    f"{doc}.md is required — generate it first",
                    "missing_prerequisite",
                    file=f"{doc}.md",
                    step=doc,
                ),
                409,
            )
    return {
        "status": runner.try_run_assignment_step(
            course, assignment, step, fresh=fresh and pdf_only
        )
    }


@app.post(
    "/courses/{course}/assignments/{assignment}/files/{file}/transcribe",
    responses=answers(FileTextStarted),
)
async def transcribe_assignment_file(
    course: str, assignment: str, file: str, force: bool = Query(False)
):
    """Get one file's text: a PDF starts (or restarts) a Gemini run, other types convert inline (`done`). `skipped` when
    its switch is off, its type is unsupported or an image, or it has text and `force` is off. Docs: PIPELINE.md#file-transcription."""

    try:
        skipped = await asyncio.to_thread(
            assignment_text.request, course, assignment, file, force=force
        )
    except db_client.DbClientError as e:
        if e.code not in ("lecture_not_found", "file_not_found"):
            raise
        return _error(failure(str(e), e.code, **e.params), 404)
    return {"status": skipped or assignment_text.try_start(course, assignment, file)}


@app.delete(
    "/courses/{course}/assignments/{assignment}/files/{file}/transcribe/retry",
    responses=answers(RetryCancelled),
)
async def assignment_text_cancel_retry(course: str, assignment: str, file: str):
    """Cancel a file transcription's waiting auto retry; its error stays. `cancelled` is false when none waited."""

    return {
        "cancelled": assignment_text.engine.cancel_retry(
            assignment_text.skey(course, assignment, file)
        )
    }


@app.post(
    "/courses/{course}/assignments/{assignment}/files/{file}/transcribe/retry/now",
    responses=answers(RetryFired),
)
async def assignment_text_retry_now(course: str, assignment: str, file: str):
    """Fire a file transcription's waiting auto retry now. `fired` is false when none waited."""

    return {
        "fired": assignment_text.engine.run_retry_now(
            assignment_text.skey(course, assignment, file)
        )
    }


@app.post("/courses/{course}/merged", responses=answers(RunStarted))
async def merge_pdfs(course: str, body: course_merged.MergeRequest):
    """Join the chosen parts' summary.pdf under one title. Refusals and the run: docs/PIPELINE.md#merged-pdf."""

    try:
        title, name = await asyncio.to_thread(course_merged.validate, body, course)
    except course_merged.Refused as e:
        return _error(e.body, e.status)
    except db_client.DbClientError as e:
        if not _is_user_actionable(e):
            raise
        return _error(failure(str(e), e.code, **e.params), 409)
    return {"status": course_merged.try_start(course, title, name, body.parts)}


@app.post("/courses/{course}/merged/{name}/summarize", responses=answers(RunStarted))
async def summarize_merged_pdf(course: str, name: str):
    """Summarize a merge's Markdown snapshot with Gemini → PDF → Drive. Refusals and the run: docs/PIPELINE.md#merged-summary."""

    try:
        stored = await asyncio.to_thread(course_merged_summary.validate, course, name)
    except course_merged.Refused as e:
        return _error(e.body, e.status)
    except db_client.DbClientError as e:
        if not _is_user_actionable(e):
            raise
        return _error(failure(str(e), e.code, **e.params), 409)
    return {"status": course_merged_summary.try_start(course, stored)}


@app.delete(
    "/courses/{course}/merged/{name}/summarize/retry", responses=answers(RetryCancelled)
)
async def merged_summary_cancel_retry(course: str, name: str):
    """Cancel a merge summary's waiting auto retry; its error stays. `cancelled` is false when none waited."""

    return {
        "cancelled": course_merged_summary.engine.cancel_retry(
            course_merged_summary.skey(course, name)
        )
    }


@app.post(
    "/courses/{course}/merged/{name}/summarize/retry/now", responses=answers(RetryFired)
)
async def merged_summary_retry_now(course: str, name: str):
    """Fire a merge summary's waiting auto retry now. `fired` is false when none waited."""

    return {
        "fired": course_merged_summary.engine.run_retry_now(
            course_merged_summary.skey(course, name)
        )
    }


@app.post(
    "/courses/{course}/lectures/{lecture}/pipeline", responses=answers(RunStarted)
)
async def run_pipeline(course: str, lecture: str, kind: Kind = Query("lecture")):
    try:
        refusal = await runner.pipeline_refusal(course, lecture, kind)
    except db_client.DbClientError as e:
        if not _is_user_actionable(e):
            raise
        return _error(failure(str(e), e.code, **e.params), 409)
    if refusal:
        return _error(
            failure(refusal["message"], refusal["code"], **refusal["params"]), 409
        )
    return {"status": runner.try_run_pipeline(course, lecture, kind)}


@app.post(
    "/courses/{course}/lectures/{lecture}/queue/front", responses=answers(MovedToFront)
)
async def queue_front(course: str, lecture: str, kind: Kind = Query("lecture")):
    return {"status": runner.move_to_front(course, lecture, kind)}


@app.post(
    "/courses/{course}/lectures/{lecture}/video-arrived",
    responses=answers(ArrivalQueued),
)
async def video_arrived(course: str, lecture: str, kind: Kind = Query("lecture")):
    """A source (video.mp4 or an original audio) landed on disk. The database reports the fact; AUTO_RUN decides how much
    of the pipeline it starts, and the work is queued rather than run inline."""

    return {"status": runner.enqueue_arrival(course, lecture, kind)}


# ---- Overview (course-level, not per-lecture — state lives in course/runner.py) ----


async def _find_course(course: str) -> dict | None:
    """Locate a course node in the tree; None when no course goes by that name."""

    tree = await asyncio.to_thread(db_client.get_tree)
    return next((c for c in tree if c.get("name") == course), None)


@app.post("/courses/{course}/overview/generate", responses=answers(RunStarted))
async def overview_generate(
    course: str,
    extractors: str | None = Query(None),
    from_phase: str | None = Query(None),
    skip_existing: bool = Query(False),
):
    """Generate a course overview for the given extractor slugs, from `from_phase`
    through to_pdf. Semantics of the run and both flags: docs/OVERVIEW.md."""

    phase, err = course_runner.resolve_from_phase(from_phase)
    if err:
        return _error(err, 400)

    slugs, err = course_runner.resolve_slugs(extractors)
    if err:
        return _error(err, 400)

    try:
        course_node = await _find_course(course)
    except db_client.DbClientError as e:
        if not _is_user_actionable(e):
            raise
        return _error(failure(str(e), e.code, **e.params), 409)
    if course_node is None:
        return _error(
            failure(f"course not found: {course}", "course_not_found", course=course),
            404,
        )
    return {
        "status": course_runner.try_run_generate(
            course, course_node, slugs, phase, skip_existing
        )
    }


@app.get("/courses/{course}/overview/status", responses=answers(OverviewStatus))
async def overview_status(course: str):
    """Overview status for a course, aggregated over the shared per-(course, slug) store."""

    return course_runner.get_status(course)


@app.delete("/courses/{course}/overview/retry", responses=answers(RetryCancelled))
async def overview_cancel_retry(course: str, extractor: str = Query(...)):
    """Cancel an extractor's waiting auto retry; its error stays. `cancelled` is false when none waited."""

    return {"cancelled": course_runner.engine.cancel_retry((course, extractor))}


@app.post("/courses/{course}/overview/retry/now", responses=answers(RetryFired))
async def overview_retry_now(course: str, extractor: str = Query(...)):
    """Fire an extractor's waiting auto retry now. `fired` is false when none waited."""

    return {"fired": course_runner.engine.run_retry_now((course, extractor))}


@app.get("/overview/extractors", responses=answers(ExtractorList))
def overview_extractors():
    """Static extractor listing. `slug` is the stable id, `title` is the label."""

    return {
        "extractors": [
            {"slug": e.slug, "title": e.title, "phases": e.phase_ids}
            for e in overview.EXTRACTORS
        ]
    }


@app.post("/run-all", responses=answers(RunAllStarted | RunAllIdle))
async def run_all_endpoint():
    """Scan for pending lectures and queue them, joining a live run when one is draining. Always
    the full pipeline — AUTO_RUN caps automatic work, never a run the user asked for."""

    try:
        pending = await step_rules.scan_pending()
    except db_client.DbClientError as e:
        if not _is_user_actionable(e):
            raise
        return _error(failure(str(e), e.code, **e.params), 409)
    if not pending:
        return {"status": "empty_queue"}
    runner.clear_provider_blocks()
    queued = [
        runner.enqueue(QueueEntry(course, lecture, kind, "full"))
        for course, lecture, kind in pending
    ]
    if not any(queued):
        return {"status": "all_in_flight"}
    runner.db_client.notify("runner")
    return {"status": "started", **pipeline_status.get_status()}


@app.post("/auto-remove/apply", responses=answers(AutoRemoveSweep))
async def auto_remove_apply():
    """Apply the live AUTO_REMOVE rule to every existing lecture now; awaited, so the answer is the
    counts {removed, locked, deferred, failed} of lectures (docs/PIPELINE.md, Auto-remove)."""

    try:
        return await auto_remove.apply_auto_remove()
    except db_client.DbClientError as e:
        if not _is_user_actionable(e):
            raise
        return _error(failure(str(e), e.code, **e.params), 409)


@app.delete("/retry", responses=answers(RetryCancelled))
async def cancel_retry(
    course: str,
    lecture: str,
    kind: Literal["lecture", "recitation", "assignment"] = Query("lecture"),
):
    """Cancel a step's waiting auto retry (`lecture` carries the assignment name for kind=assignment);
    its error stays. `cancelled` is false when none waited."""

    return {
        "cancelled": run_state.engine.cancel_retry(
            run_state.skey(course, lecture, kind)
        )
    }


@app.post("/retry/now", responses=answers(RetryFired))
async def retry_now(
    course: str,
    lecture: str,
    kind: Literal["lecture", "recitation", "assignment"] = Query("lecture"),
):
    """Fire a step's waiting auto retry now, as if its timer elapsed. `fired` is false when none waited."""

    return {
        "fired": run_state.engine.run_retry_now(run_state.skey(course, lecture, kind))
    }


@app.get("/tree", responses=answers(list[TreeCourse]))
def course_tree():
    """The database's course tree with each lecture's `progress` on it: files and state as one snapshot."""

    try:
        tree = db_client.get_tree()
    except db_client.DbClientError as e:
        if not _is_user_actionable(e):
            raise
        return _error(failure(str(e), e.code, **e.params), 409)
    # Plain JSON already, so it skips FastAPI's encoder, which walks every value of a large tree.
    return JSONResponse(progress.with_progress(tree))


@app.get("/status", responses=answers(StatusReply))
async def runner_status_endpoint():
    """Live status snapshot for the runner. Cheap; refetched by the UI on each SSE notify."""

    # Async so runner state is read on the loop that mutates it, never a threadpool. The snapshot is
    # built before the prune, which runs behind it and pings SSE if it removed anything.
    status = pipeline_status.get_status()
    pipeline_status.schedule_prune()
    return status


@app.get("/timing/{operation}", responses=answers(TimingStats))
def timing_stats(operation: str, file_size_bytes: int = Query(...)):
    """Return a calibrated ETA estimate for the given operation and file size."""

    return get_stats(operation, file_size_bytes)


class TimingSample(BaseModel):
    operation: str
    file_size_bytes: int
    duration_seconds: float


@app.post("/timing", responses=answers(Done))
def timing_record(sample: TimingSample):
    """Record one duration sample."""

    try:
        return record(sample.operation, sample.file_size_bytes, sample.duration_seconds)
    except CodedError as e:
        return _error(failure(str(e), e.code, **e.params), 400)


# ---- Summary prompt ----


_SUMMARY_PROMPT_REFUSALS = {
    "bad_request_body": 400,
    "summary_section_title_invalid": 400,
    "course_not_found": 404,
    "summary_section_not_found": 404,
    "summary_section_title_taken": 409,
    "data_root_not_configured": 409,
    "file_locked": 423,
}


def _summary_prompt(act):
    """Answer what `act` returns, or its refusal by name; any other failure goes to the middleware."""

    try:
        return act()
    except CodedError as e:
        if e.code not in _SUMMARY_PROMPT_REFUSALS:
            raise
        return _error(
            failure(str(e), e.code, **e.params), _SUMMARY_PROMPT_REFUSALS[e.code]
        )


@app.get("/summary-prompt", responses=answers(SummaryPrompt))
def summary_prompt_settings(course: str | None = Query(None)):
    """The summary-prompt settings that apply to `course`, or to every course without one."""

    return _summary_prompt(
        lambda: summary_settings.view(summary_settings.load(course), course)
    )


@app.patch("/summary-prompt", responses=answers(SummaryPrompt))
def change_summary_prompt(
    patch: summary_settings.SummaryPromptPatch, course: str | None = Query(None)
):
    """Change a scope's settings; omitted fields stay, null returns one to what the scope follows."""

    return _summary_prompt(
        lambda: summary_settings.view(summary_settings.change(course, patch), course)
    )


@app.post("/summary-prompt/sections", responses=answers(SummarySectionAdded))
def add_summary_section(
    section: summary_settings.NewSummarySection, course: str | None = Query(None)
):
    """Add the user's own section to a scope; answers its id beside the settings."""

    def add():
        id, settings = summary_settings.add_section(course, section)
        return {"id": id, "settings": summary_settings.view(settings, course)}

    return _summary_prompt(add)


@app.delete("/summary-prompt/sections/{id}", responses=answers(SummaryPrompt))
def delete_summary_section(id: str, course: str | None = Query(None)):
    """Delete an own section from the scope that made it."""

    return _summary_prompt(
        lambda: summary_settings.view(
            summary_settings.delete_section(course, id), course
        )
    )


@app.post(
    "/courses/{course}/lectures/{lecture}/summary-try", responses=answers(RunStarted)
)
async def start_summary_try(course: str, lecture: str, kind: Kind = Query("lecture")):
    """Write a test summary under today's prompt settings, leaving the lecture's own untouched."""

    if not await asyncio.to_thread(executors.summarize_ready, course, lecture, kind):
        return _error(
            failure(
                "transcript.txt is required — run Transcribe first",
                "missing_prerequisite",
                file="transcript.txt",
                step="transcribe",
            ),
            409,
        )
    return {"status": summary_try.try_start(course, lecture, kind)}


@app.get(
    "/courses/{course}/lectures/{lecture}/summary-try", responses=answers(SummaryTry)
)
async def read_summary_try(course: str, lecture: str, kind: Kind = Query("lecture")):
    """Where the lecture's test summary stands, with its text once written."""

    return summary_try.state(course, lecture, kind)


@app.delete("/courses/{course}/lectures/{lecture}/summary-try", responses=answers(Done))
async def drop_summary_try(course: str, lecture: str, kind: Kind = Query("lecture")):
    """Forget the lecture's test summary, running or done; having none is success."""

    summary_try.drop(course, lecture, kind)
    return {"status": "ok"}


def _no_summary_try(course: str, lecture: str):
    return _error(
        failure(
            f"no test summary for {course}/{lecture}",
            "summary_try_missing",
            lecture=lecture,
        ),
        404,
    )


@app.get("/courses/{course}/lectures/{lecture}/summary-try/pdf")
async def summary_try_pdf(course: str, lecture: str, kind: Kind = Query("lecture")):
    """The test summary's PDF; 404 when there is none or it did not render."""

    done = summary_try.tries.get(run_state.skey(course, lecture, kind))
    if done is None or done.pdf is None:
        return _no_summary_try(course, lecture)
    # The next try answers at this same address.
    return Response(
        done.pdf, media_type="application/pdf", headers={"Cache-Control": "no-store"}
    )


@app.post(
    "/courses/{course}/lectures/{lecture}/summary-try/replace",
    responses=answers(RunStarted),
)
async def take_summary_try(course: str, lecture: str, kind: Kind = Query("lecture")):
    """Make the test summary the lecture's own, through the summarize step's write path."""

    done = summary_try.tries.get(run_state.skey(course, lecture, kind))
    if done is None:
        return _no_summary_try(course, lecture)
    return {
        "status": runner.try_run_step(
            course, lecture, kind, "summarize", draft=done.draft
        )
    }


# ---- Config ----


_CONFIG_TYPES = {"boolean": bool, "integer": int, "list": list[str]}

# Every setting this service owns, each optional, plus the launcher's error-reports switch.
ConfigUpdate = create_model(
    "ConfigUpdate",
    **{
        field: (_CONFIG_TYPES.get(rule["type"], str) | None, None)
        for field, rule in SETTINGS.items()
        if rule["owner"] == "backend"
    },
    error_reports=(bool | None, None),
)


class KeyProbe(BaseModel):
    provider: str
    key: str


@app.post("/config", responses=answers(ConfigApplied))
async def config_update(update: ConfigUpdate):
    """Apply a partial settings body to the running process; omitted fields are left alone.
    The response names the applied fields only — a key value is never logged or echoed."""

    values = update.model_dump(exclude_unset=True)
    # Not an env var: the switch is the Sentry transport gate, so it stops sending from this call on.
    if values.get("error_reports") is not None:
        sentry_policy.set_reporting(values.pop("error_reports"))
        applied = ["error_reports"]
    else:
        applied = []
    drive_was_on = settings.drive_enabled()
    applied += settings.apply_config(values)
    if settings.drive_enabled() != drive_was_on:
        # Drive decides every lecture's `progress`, so `/tree` changed with no write on disk.
        await asyncio.to_thread(db_client.notify, "tree")
    if values.get("auto_retry") is False:
        run_state.engine.cancel_all_retries()
        course_runner.engine.cancel_all_retries()
        course_merged_summary.engine.cancel_all_retries()
        assignment_text.engine.cancel_all_retries()
    return {"status": "ok", "applied": applied}


@app.get("/config/options", responses=answers(ConfigOptions))
def config_options():
    """The choices the settings screens render: the provider table (minus its internal
    base URL and probe) and the curated Gemini models as `{id, name}`."""

    return {
        "providers": providers.public_providers(),
        "gemini_models": [
            {"id": i, "name": n} for i, n in settings.GEMINI_MODEL_NAMES.items()
        ],
    }


@app.post("/config/probe-key", responses=answers(KeyVerdict))
async def config_probe_key(probe: KeyProbe):
    """Check one API key against its provider. → `{"result": "valid"|"rejected"|"unverified"}`;
    `unverified` means we could not reach the provider, never that the key is bad."""

    if probe.provider not in providers.PROVIDERS:
        return _error(
            failure(
                f"unknown provider: {probe.provider}",
                "unknown_provider",
                provider=probe.provider,
            ),
            400,
        )
    result = await asyncio.to_thread(providers.probe_key, probe.provider, probe.key)
    return {"result": result}


@app.get("/config/drive/status", responses=answers(DriveStatus))
def drive_status():
    """Whether a Drive token is stored, a consent flow is waiting on the user, and whether a
    pipeline step gave up for want of a token."""

    return google_auth.drive_status()


@app.post("/config/drive/connect", responses=answers(DriveConsent))
async def drive_connect():
    """Start the Google consent flow and answer with its URL, without waiting for the user.
    The backend opens the browser itself, so the URL is the UI's 'didn't open?' fallback."""

    google_auth.bind_loop(asyncio.get_running_loop(), runner.clear_drive_not_connected)
    try:
        auth_url = await asyncio.to_thread(google_auth.start_consent)
    except CodedError as e:
        return _error(failure(str(e), e.code, **e.params), 500)
    return {"auth_url": auth_url}


@app.post("/config/drive/disconnect", responses=answers(Done))
def drive_disconnect():
    """Delete the stored Drive token; already disconnected is success."""

    google_auth.disconnect()
    return {"status": "ok"}


# Packaged entry point only — dev runs `uvicorn backend_main:app --reload`, which never reaches this.
if __name__ == "__main__":
    runtime.serve(app, default_port=DEFAULT_PORT)
