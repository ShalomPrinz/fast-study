"""What each JSON route of this service answers, declared for the OpenAPI spec only: a route names its shape in
`responses=`, so FastAPI never filters or converts a reply. `npm run types` turns these into the window's types."""

from course.overview import Phase
from pipeline.step_rules import STEP_INPUT, STEP_OUTPUT
from pipeline.summary_prompt import LENGTHS
from timing import ASSIGNMENT_OPERATIONS, DOWNLOAD_OPERATIONS, MERGE_OPERATIONS
from typing_extensions import Literal, NotRequired, TypeAliasType, TypedDict


def answers(shape) -> dict:
    """The `responses=` of a route whose 200 carries this shape."""

    return {200: {"model": shape}}


# Flat values only: no nesting and no prose (docs/ERROR-CODES.md at the repo root).
ErrorParams = TypeAliasType("ErrorParams", dict[str, str | int | float | bool | None])


class Failure(TypedDict):
    """The body of every refusal."""

    error: str
    code: str
    params: ErrorParams


class Health(TypedDict):
    """Liveness only."""

    status: Literal["ok"]


class ToolFailure(TypedDict):
    """Why one external binary cannot be used."""

    code: str
    state: str
    params: ErrorParams


ToolStatus = TypeAliasType("ToolStatus", Literal["ok"] | ToolFailure)


class ToolsReply(TypedDict):
    """The startup probe's result, by tool name."""

    tools: dict[str, ToolStatus]


class SupportedMaterials(TypedDict):
    """The extensions Gemini can read, lower-case and dot-less."""

    extensions: list[str]


# ---- GET /tree ----

Step = TypeAliasType("Step", Literal[tuple(STEP_OUTPUT)])
# Sorted: a frozenset's order changes per process, and the generated file must not.
TimingOperation = TypeAliasType(
    "TimingOperation",
    Literal[
        *STEP_OUTPUT,
        "summarize_materials",
        *sorted(ASSIGNMENT_OPERATIONS | MERGE_OPERATIONS | DOWNLOAD_OPERATIONS),
    ],
)


class StageTiming(TypedDict):
    """What to ask `/timing` with for the step's ETA."""

    operation: TimingOperation
    bytes: int


class Stage(TypedDict):
    """One row of a lecture's pipeline; `step`, `input` and `timing` are null on the video's, which no step makes."""

    file: Literal["video.mp4", *STEP_OUTPUT.values()]
    step: Step | None
    input: Literal[tuple(STEP_INPUT.values())] | None
    # The file exists, or was removed once a later stage was made from it.
    done: bool
    # A materials-only lecture goes without it.
    skipped: bool
    # The step's input is on disk; a materials-only summarize needs none.
    ready: bool
    timing: StageTiming | None


class LectureProgress(TypedDict):
    """Where a lecture stands, decided here alone; the window only renders it."""

    # A video or original audio, on disk or removed.
    hasSource: bool
    complete: bool
    # It has a source and is not complete: what Run-all would pick up.
    pending: bool
    # What Run Remaining would start with; null when nothing can run.
    nextStep: Step | None
    summaryFromMaterials: bool
    # The rows to show, in order.
    stages: list[Stage]


class TreeLecture(TypedDict):
    """The database's StoredLecture, passed through, plus the one field this service adds."""

    progress: LectureProgress


class TreeCourse(TypedDict):
    """The database's StoredCourse, passed through, with this service's lectures."""

    lectures: list[TreeLecture]
    recitations: list[TreeLecture]


# ---- Runs ----


class RunStarted(TypedDict):
    """`busy` when that run is already in flight."""

    status: Literal["started", "busy"]


class FileTextStarted(TypedDict):
    """`done` for a file converted inline, `skipped` for one with nothing to do."""

    status: Literal["started", "busy", "skipped", "done"]


class ArrivalQueued(TypedDict):
    """What AUTO_RUN made of a source that landed."""

    status: Literal["queued", "off", "busy"]


class MovedToFront(TypedDict):
    """`not_queued`: the lecture started or left the queue before the move landed."""

    status: Literal["moved", "not_queued"]


class RetryCancelled(TypedDict):
    """False when no retry waited."""

    cancelled: bool


class RetryFired(TypedDict):
    """False when no retry waited."""

    fired: bool


class RetryInfo(TypedDict):
    """A waiting auto retry: `attempt` of `of`, firing at the UTC instant `at` (ISO)."""

    attempt: int
    of: int
    at: str


# An assignment, a merge or a file rides in the lecture slot, so a kind names more than a tree lecture's.
StatusKind = TypeAliasType(
    "StatusKind",
    Literal[
        "lecture",
        "recitation",
        "assignment",
        "merged",
        "merged_summary",
        "assignment_file",
    ],
)


class InFlight(TypedDict):
    """One run in flight."""

    course: str
    # The assignment's name when `kind` is `assignment` or `assignment_file`, the merged PDF's when `merged` or `merged_summary`.
    lecture: str
    kind: StatusKind
    step: str
    started_at: str
    # Merge and merge-summary runs only: another run of the course holds the lock, so this one has not started.
    waiting: NotRequired[bool]
    # The bytes the run's ETA is sized by; null until they are known, absent on a lecture's or assignment's run.
    size: NotRequired[int | None]
    # Merge-summary runs only: the chain's step ids, `drive` absent when Drive is off.
    steps: NotRequired[list[str]]
    # The timing bucket of the current step, where the step's name is not one.
    operation: NotRequired[TimingOperation]
    # `assignment_file` runs only: the file being transcribed.
    file: NotRequired[str]


class RunFailure(TypedDict):
    """The last failure of one run, kept until its next start."""

    step: str
    message: str
    code: str
    params: ErrorParams
    # Whose quota or rate limit it hit.
    provider: Literal["gemini", "groq"] | None
    # A run-all stopped on another lecture's limit, before calling that provider.
    blocked: bool
    # Present only while an automatic retry waits.
    retry: NotRequired[RetryInfo]
    # `assignment_file` failures only: which file.
    course: NotRequired[str]
    lecture: NotRequired[str]
    kind: NotRequired[StatusKind]
    file: NotRequired[str]


class SweepFailure(TypedDict):
    """An unexpected exception that aborted one lecture of a sweep, not a step's own failure."""

    message: str
    code: str
    params: ErrorParams


class SweepState(TypedDict):
    """The queue runner's progress."""

    running: bool
    total: int
    done: int
    last_error: SweepFailure | None


class QueuedLecture(TypedDict):
    """One lecture waiting for the runner."""

    course: str
    lecture: str
    kind: Literal["lecture", "recitation"]
    # How far the trigger may take it: every remaining step, or audio.mp3 and no further.
    depth: Literal["full", "audio"]


class RunNotice(TypedDict):
    """A heads-up that is not a failure; `id` is unique across both status routes and increases."""

    id: int
    code: str
    params: ErrorParams
    # Absent on an overview's notice.
    course: NotRequired[str]
    lecture: NotRequired[str]
    kind: NotRequired[StatusKind]


class StatusReply(TypedDict):
    """Everything in flight, waiting or failed; in memory only, so a restart empties it."""

    runner: SweepState
    in_flight: list[InFlight]
    errors: dict[str, RunFailure]
    # In the order the runner will take them.
    queue: list[QueuedLecture]
    # Courses with an overview generation pending or running.
    overview_running: list[str]
    notices: list[RunNotice]


class RunAllStarted(StatusReply):
    """A run-all that queued something, with the status it left."""

    status: Literal["started"]


class RunAllIdle(TypedDict):
    """A run-all with nothing to queue."""

    status: Literal["empty_queue", "all_in_flight"]


class AutoRemoveSweep(TypedDict):
    """Lecture counts from one sweep: files deleted, skipped over a file open elsewhere, left to their own run's end, and failed."""

    removed: int
    locked: int
    deferred: int
    failed: int


# ---- Course overview ----

CoursePhase = TypeAliasType("CoursePhase", Literal[tuple(p.id for p in Phase)])


class ExtractorInfo(TypedDict):
    """One overview extractor: `slug` is the stable id, `title` the label."""

    slug: str
    title: str
    phases: list[CoursePhase]


class ExtractorList(TypedDict):
    """Every overview extractor."""

    extractors: list[ExtractorInfo]


class ExtractorState(TypedDict):
    """Where one extractor's run stands, kept after it ends."""

    status: Literal["pending", "running", "done", "skipped", "error"]
    # The next three on a skip or an error only.
    message: NotRequired[str]
    code: NotRequired[str]
    params: NotRequired[ErrorParams]
    phase: NotRequired[CoursePhase]
    # ISO stamp of when this branch's phase chain began: one per chain, not per phase.
    started_at: NotRequired[str | None]
    # Present only while an automatic retry waits.
    retry: NotRequired[RetryInfo]


class OverviewStatus(TypedDict):
    """A course's overview runs, by extractor slug."""

    running: bool
    extractors: dict[str, ExtractorState]
    notices: list[RunNotice]


# ---- Timing ----


class NoTiming(TypedDict):
    """No sample of this operation yet."""

    message: Literal["not-enough-data"]


class TimingEstimate(TypedDict):
    """Durations in seconds; `estimated` is for the asked size."""

    shortest: float
    longest: float
    average: float
    estimated: float


TimingStats = TypeAliasType("TimingStats", NoTiming | TimingEstimate)


# ---- Summary prompt ----


class SummarySection(TypedDict):
    """One section of the summary as it applies to the asked scope."""

    id: str
    # `topics` is the lecture's own content: it has no title and cannot be switched off.
    kind: Literal["builtin", "topics", "own"]
    title: str | None
    # The user's instructions; null while the built-in wording is sent.
    text: str | None
    on: bool
    # What this scope itself changed; sending one as null returns it to what the scope follows.
    changed: list[Literal["title", "text", "on"]]
    # An own section this scope made; one a course follows can only be switched off there.
    deletable: bool


class SummaryPrompt(TypedDict):
    """The summary-prompt settings of one course, or of every course; sections in the summary's order."""

    sections: list[SummarySection]
    # A preset, or the most pages.
    length: Literal[tuple(LENGTHS)] | int
    instructions: str
    changed: list[Literal["order", "length", "instructions"]]


class SummarySectionAdded(TypedDict):
    """The new section's id, with the settings that now hold it."""

    id: str
    settings: SummaryPrompt


class SummaryTry(TypedDict):
    """A lecture's test summary; in memory only, so a restart empties it."""

    status: Literal["none", "running", "done", "error"]
    # UTC, while it runs.
    started_at: str | None
    # The Markdown, once done.
    content: str | None
    # `GET .../summary-try/pdf` has one; false on a done one whose render failed.
    has_pdf: bool
    error: RunFailure | None


# ---- Config ----


class Done(TypedDict):
    """Nothing to report beyond success."""

    status: Literal["ok"]


class ConfigApplied(TypedDict):
    """The names of the settings applied, never a value."""

    status: Literal["ok"]
    applied: list[str]


class ProviderInfo(TypedDict):
    """What an API-key field renders of its provider."""

    id: str
    display_name: str
    key_prefix: str
    console_url: str


class GeminiModel(TypedDict):
    """`id` is what is stored and sent; `name` is what the user reads."""

    id: str
    name: str


class ConfigOptions(TypedDict):
    """The choices the settings screens render."""

    providers: list[ProviderInfo]
    gemini_models: list[GeminiModel]


class KeyVerdict(TypedDict):
    """`unverified` means the provider was not reached, never that the key is bad."""

    result: Literal["valid", "rejected", "unverified"]


class DriveStatus(TypedDict):
    """Whether a token is stored, a consent flow waits on the user, and a step gave up for want of a token."""

    connected: bool
    pending: bool
    consent_needed: bool


class DriveConsent(TypedDict):
    """The consent page the backend has already opened a browser on."""

    auth_url: str
