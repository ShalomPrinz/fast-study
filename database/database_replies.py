"""What each JSON route of this service answers, declared for the OpenAPI spec only: a route names its shape in
`responses=`, so FastAPI never filters or converts a reply. `npm run types` turns these into the window's types."""

from fs.paths import ASSIGNMENT_DOCS, PREDEFINED_FILES
from settings_schema import SETTINGS
from typing_extensions import Literal, NotRequired, TypeAliasType, TypedDict


def answers(shape) -> dict:
    """The `responses=` of a route whose 200 carries this shape."""

    return {200: {"model": shape}}


Kind = TypeAliasType("Kind", Literal["lecture", "recitation"])
# Flat values only: no nesting and no prose (docs/ERROR-CODES.md at the repo root).
ErrorParams = TypeAliasType("ErrorParams", dict[str, str | int | float | bool | None])


class Failure(TypedDict):
    """The body of every refusal."""

    error: str
    code: str
    params: ErrorParams


class FileInfo(TypedDict):
    """One predefined file of a lecture; `size` and `mtime` are null while it is absent."""

    exists: bool
    size: int | None
    mtime: float | None
    # `drive_url.txt` only: its content.
    url: NotRequired[str]
    # `summary.pdf` only: the LaTeX warning of a PDF that rendered anyway.
    warning: NotRequired[str]
    # `video.mp4` only: seconds read from the MP4 header, omitted while absent, mid-download or unreadable.
    duration: NotRequired[float]


FileStatus = TypedDict("FileStatus", dict.fromkeys(PREDEFINED_FILES, FileInfo))


class MaterialInfo(TypedDict):
    """A lecture's `material.<ext>` or `material.<n>.<ext>` file; names are never reused."""

    name: str
    size: int
    mtime: float
    # The discovery row's `ref`.
    source: NotRequired[str]
    # The original name.
    filename: NotRequired[str]
    # Present only once set; absent means attached.
    attach: NotRequired[bool]


class SourceAudio(TypedDict):
    """The lecture's uploaded original audio (`source_audio.<ext>`), a peer of `video.mp4`."""

    name: str
    ext: str
    size: int
    mtime: float


class TranscribePartial(TypedDict):
    """How far a stopped transcription got, in chunks."""

    completed: int
    total: int


# The intermediates a lecture can lose once a later stage is made from them.
RemovableFile = TypeAliasType("RemovableFile", Literal["video.mp4", "audio.mp3"])


class StoredLecture(TypedDict):
    """One lecture or recitation as this service's `/tree` lists it."""

    name: str
    files: FileStatus
    # Null when there is none.
    sourceAudio: SourceAudio | None
    # The lecture's source is an original audio, even after the file was removed.
    sourceIsAudio: bool
    # Ordered by material index ascending.
    materials: list[MaterialInfo]
    # Disk names attached at the last Summarize, even if skipped as empty; null when none recorded.
    summaryMaterials: list[str] | None
    # Titles of the user's own sections the last Summarize asked for; absent when there were none.
    summarySections: NotRequired[list[str]]
    transcribePartial: TranscribePartial | None
    # Missing from disk while a later stage's file is there, whoever deleted it.
    removed: list[RemovableFile]
    # The user marked it studied.
    done: bool
    # The summary's graphs wait to be cropped.
    figuresPending: bool
    # The discovery row's `ref` its video came from; absent for a hand-placed one, kept after the video is removed.
    videoSource: NotRequired[str]
    # The same for its original audio.
    audioSource: NotRequired[str]


class AssignmentFile(TypedDict):
    """One file of a course assignment."""

    name: str
    size: int
    mtime: float
    # The discovery row's `ref`, absent on a hand-placed file.
    source: NotRequired[str]
    # Whether the file goes to Gemini when a doc is generated; true unless the user switched it off.
    attach: bool
    # When its Markdown transcription was written; null while there is none.
    text_mtime: float | None


class AssignmentLecture(TypedDict):
    """A chosen course-material entry, by the name and kind that locate its summary."""

    name: str
    kind: Kind


class AssignmentDocInfo(TypedDict):
    """One generated doc's files."""

    md_mtime: float
    pdf_mtime: float | None
    pdf_warning: str | None


# Null for a doc with no md yet.
AssignmentDocs = TypedDict(
    "AssignmentDocs", dict.fromkeys(ASSIGNMENT_DOCS, AssignmentDocInfo | None)
)


class Assignment(TypedDict):
    """One course assignment; a downloaded file never changes `done`, the user's own mark."""

    name: str
    done: bool
    files: list[AssignmentFile]
    # Existing entries only, in selection order.
    lectures: list[AssignmentLecture]
    docs: AssignmentDocs


class StoredCourse(TypedDict):
    """One course as this service's `/tree` lists it."""

    name: str
    # The resolved course-structure flag: its recitations list among its lectures.
    lectures_only: bool
    source_url: str | None
    # Discovery `ref`s the user marked irrelevant, or the downloader refused.
    skipped: list[str]
    lectures: list[StoredLecture]
    recitations: list[StoredLecture]
    # Never folded into lectures, whatever `lectures_only` says.
    assignments: list[Assignment]


class Health(TypedDict):
    """Liveness only."""

    status: Literal["ok"]


class CreatedName(TypedDict):
    """The name on disk, which the service may have sanitized."""

    name: str


class SummarySectionChange(TypedDict):
    """What the user changed in one section of the summary; each field is absent while it is not changed."""

    title: NotRequired[str]
    text: NotRequired[str]
    on: NotRequired[bool]


class SummaryPromptChanges(TypedDict):
    """What the user changed in the summary prompt; the backend owns these fields and this service only stores them."""

    sections: NotRequired[dict[str, SummarySectionChange]]
    order: NotRequired[list[str]]
    # A preset's name, or the user's own `min` and `max` pages.
    length: NotRequired[str | dict[str, int]]
    instructions: NotRequired[str]


class StoredSummaryPrompt(TypedDict):
    """One scope's changes, `{}` when there are none."""

    settings: SummaryPromptChanges


class SkippedRefs(TypedDict):
    """A course's whole skip set after the change."""

    refs: list[str]


class FilePath(TypedDict):
    """An absolute path on this machine."""

    path: str


class AudioPath(FilePath):
    """The original audio's absolute path, with its extension."""

    ext: str


class MovedToSource(TypedDict):
    """The source file a material became."""

    file: str


class MaterialList(TypedDict):
    """A lecture's materials, index-ordered."""

    materials: list[MaterialInfo]


class ImportedMaterial(TypedDict):
    """A material stored from a local file; `originalKept` when a move had to leave the original behind."""

    name: str
    originalKept: bool


class FigureList(TypedDict):
    """The summary's figure names, in natural order."""

    figures: list[str]


class EditableText(TypedDict):
    """A Markdown file the user may edit; `hasOriginal` while the text before the first edit is kept."""

    content: str
    hasOriginal: bool


class StoredAssignmentFile(TypedDict):
    """The assignment and file names an upload was stored under."""

    assignment: str
    name: str


class FileText(TypedDict):
    """An assignment file's Markdown transcription."""

    content: str


class CourseSummary(TypedDict):
    """One non-empty summary.md of a course."""

    name: str
    kind: Kind
    content: str


class CourseSummaries(TypedDict):
    """Every summary of a course, for the client's search."""

    summaries: list[CourseSummary]


class CourseFile(TypedDict):
    """One file of a course's overview folder."""

    name: str
    size: int
    mtime: float
    # Set on `{slug}.pdf` when it rendered despite LaTeX errors but is still usable.
    warning: NotRequired[str]


class CourseFiles(TypedDict):
    """A course's overview files."""

    files: list[CourseFile]


class OverviewSpan(TypedDict):
    """The first and last number in the names an overview covers."""

    start: str
    end: str


class OverviewMetaEntry(TypedDict):
    """What one extractor's last run covered; a range is null when no name in it carries a number."""

    lectures: OverviewSpan | None
    recitations: OverviewSpan | None
    generated_at: str


class OverviewMetaMap(TypedDict):
    """The overview meta, keyed by extractor slug."""

    meta: dict[str, OverviewMetaEntry]


class CourseHeadings(TypedDict):
    """Each item's first summary heading, keyed `<kind>:<name>`; items without one are absent."""

    headings: dict[str, str]


class StoredMergedPart(TypedDict):
    """One part of a merged PDF."""

    name: str
    kind: Kind
    # ISO UTC mtime of the part's `summary.pdf` when it was merged.
    pdf_mtime: str
    # The same for the part's PDF today; absent while it has none.
    current_pdf_mtime: NotRequired[str]
    # The part's folder is still in the course.
    exists: bool


class StoredMerge(TypedDict):
    """One stored merged PDF; `name` is the sanitized file stem every URL and `/status` key uses."""

    name: str
    title: str
    # ISO UTC.
    created_at: str
    # A part's summary changed since the merge.
    stale: bool
    # The Markdown snapshot the merge saved; a merge made before that has none and cannot be summarized.
    has_markdown: bool
    # The merge's own summary PDF exists.
    summary_pdf: bool
    # Its epoch seconds.
    summary_mtime: float | None
    # It is older than the merge.
    summary_stale: bool
    parts: list[StoredMergedPart]


class MergeList(TypedDict):
    """A course's merged PDFs, newest first; only those whose PDF exists."""

    merged: list[StoredMerge]


class FoundMerge(TypedDict):
    """The name a title resolves to, and its merge; null with no meta or no PDF."""

    name: str
    entry: StoredMerge | None


def _stored(field: str, rule: dict) -> tuple[str, object]:
    """One setting as the store reports it; a key is reported as set or unset, never by value."""

    if rule["type"] == "secret":
        return f"{field}_set", bool
    # An unknown auto_run is reported as stored, so its type is any text.
    if rule["type"] == "choice" and field != "auto_run":
        return field, Literal[rule["choices"]] | None
    kinds = {"boolean": bool, "integer": int, "list": list[str]}
    return field, kinds.get(rule["type"], str) | None


StoredSettings = TypedDict(
    "StoredSettings",
    dict(_stored(f, r) for f, r in SETTINGS.items() if r["owner"] != "launcher"),
)
StoredSettings.__doc__ = "The browser-dev settings store; null means nothing stored, and the client owns every default."


class LiveCourseStructure(TypedDict):
    """The mode the running service resolves `lectures_only` against."""

    course_structure: Literal[SETTINGS["course_structure"]["choices"]]
