// Imports nothing from `@/`: `mobile/` imports this file type-only under its own tsconfig.
import type { RefObject } from 'react'

// A flat bag of named values; the protocol allows no nesting and no prose (docs/ERROR-CODES.md).
export type ErrorParams = Record<string, string | number | boolean | null>

// A failure exactly as any of the services reports it: English prose plus the machine code and
// params the protocol carries beside it.
export interface ServiceFailure {
  message: string
  code?: string | null
  params?: ErrorParams | null
  // Set while an automatic retry waits (`RunError`, `CourseExtractorState`); a `RetryLine` shows beside it.
  retry?: unknown
}

export interface InlineEdit {
  value: string
  setValue: (v: string) => void
  ref: RefObject<HTMLInputElement>
}

export type FileName =
  | 'video.mp4'
  | 'audio.mp3'
  | 'transcript.txt'
  | 'transcript.partial.txt'
  | 'summary.md'
  | 'summary.pdf'
  | 'drive_url.txt'

// The intermediates a lecture can lose once a later stage is made from them.
export type RemovableFile = 'video.mp4' | 'audio.mp3'

export type FileInfo = {
  exists: boolean
  size: number | null
  mtime: number | null
  url?: string
  warning?: string
  // `video.mp4` only: seconds read from the MP4 header, omitted while absent, mid-download or unreadable.
  duration?: number
}
export type FileStatus = Record<FileName, FileInfo>

// A lecture's `material.<ext>` / `material.2.<ext>` file of any type; names are never reused. `filename`
// is the original name, `source` the discovery row's `ref`; `attach` is present only once set (absent = attached).
export type MaterialInfo = {
  name: string
  size: number
  mtime: number
  source?: string
  filename?: string
  attach?: boolean
}

export type TranscribePartial = { completed: number; total: number }

export type LectureDerived = {
  files: FileStatus | null
  materials: MaterialInfo[]
  transcribePartial: TranscribePartial | null
  removed: RemovableFile[]
}

export type TimingStats =
  | { message: 'not-enough-data' }
  | { shortest: number; longest: number; average: number; estimated: number }

// The lecture's uploaded original audio (`source_audio.<ext>`), a peer of `video.mp4`.
export type SourceAudio = { name: string; ext: string; size: number; mtime: number }

// One row of a lecture's pipeline, as the backend worked it out (backend/docs/API.md, `GET /tree`).
export interface Stage {
  file: FileName
  // Null on the video's row, the input no step makes; `input` and `timing` are null with it.
  step: Step | null
  input: FileName | 'source_audio' | null
  // The file exists, or was removed once a later stage was made from it.
  done: boolean
  // A materials-only lecture goes without it.
  skipped: boolean
  // The step's input is on disk; a materials-only summarize needs none.
  ready: boolean
  // What to ask `/timing` with for the step's ETA.
  timing: { operation: TimingOperation; bytes: number } | null
}

// Where a lecture stands, decided by the backend alone; the frontend only renders it.
export interface LectureProgress {
  // A video or original audio, on disk or removed.
  hasSource: boolean
  complete: boolean
  // It has a source and is not complete: what Run-all would pick up.
  pending: boolean
  // What Run Remaining would start with; null when nothing can run.
  nextStep: Step | null
  summaryFromMaterials: boolean
  // The rows to show, in order.
  stages: Stage[]
}

// A lecture as the database's own `/tree` lists it, which is what the phone reads.
export interface StoredLecture {
  name: string
  files: FileStatus
  // Always present, [] when none, ordered by material index ascending.
  materials: MaterialInfo[]
  // Disk names attached at the last Summarize (supported, attach not false), even if skipped as empty; null when none recorded.
  summaryMaterials: string[] | null
  transcribePartial: TranscribePartial | null
  // The video/audio missing from disk while a later stage's file is there, whoever deleted it; [] otherwise.
  removed: RemovableFile[]
  // The user marked it studied; always present.
  done: boolean
  // The summary's graphs wait to be cropped (the `.figures_pending` marker); always present.
  figuresPending: boolean
  // The discovery row's `ref` its video came from; absent for a hand-placed video. Kept after the video is removed.
  videoSource?: string
  // The original audio source; always present, null when none.
  sourceAudio: SourceAudio | null
  // The lecture's source is an original audio, even after the file was removed; always present.
  sourceIsAudio: boolean
  // The discovery row's `ref` its audio came from; absent for a hand-placed one.
  audioSource?: string
}

export interface Lecture extends StoredLecture {
  progress: LectureProgress
}

// One file of a course assignment; `source` is the discovery row's `ref`, absent on a hand-placed file.
export type AssignmentFile = {
  name: string
  size: number
  mtime: number
  source?: string
  // Whether the file goes to Gemini when a doc is generated; true unless the user switched it off.
  attach: boolean
  // When its Markdown transcription was written; null while there is none (a file from before the feature never gets one).
  text_mtime: number | null
}

export type AssignmentDocName = 'intuition' | 'solution'
// One generated doc's files; the tree holds null for a doc with no md yet.
export type AssignmentDocInfo = {
  md_mtime: number
  pdf_mtime: number | null
  pdf_warning: string | null
}
// A chosen course-material entry, by the name and kind that locate its summary.
export type AssignmentLecture = { name: string; kind: Kind }

export interface Assignment {
  name: string
  // Marked studied by the user; a downloaded file never changes it.
  done: boolean
  files: AssignmentFile[]
  // The chosen course material, existing entries only, in selection order.
  lectures: AssignmentLecture[]
  docs: Record<AssignmentDocName, AssignmentDocInfo | null>
}

export interface Course<L extends StoredLecture = Lecture> {
  name: string
  source_url: string | null
  // The database's resolved course-structure flag: its recitations list among its lectures.
  lectures_only: boolean
  lectures: L[]
  recitations: L[]
  // Always present, [] when none; never folded into lectures, whatever `lectures_only` says.
  assignments: Assignment[]
  // Discovery `ref`s the user marked irrelevant (or the downloader refused); always present.
  skipped: string[]
}

export type Kind = 'lecture' | 'recitation'

export type Step = 'audio' | 'prepare' | 'transcribe' | 'summarize' | 'pdf' | 'drive'

// The runner also runs assignments, keyed by name in the lecture slot; they are never queued.
export type RunKind = Kind | 'assignment'
// What `/status` keys and in-flight entries can name: a merged-PDF run and a merge's summary run are course-level, so they are not a `RunKind`.
export type StatusKind = RunKind | 'merged' | 'merged_summary' | 'assignment_file'
export type AssignmentStep = 'intuition' | 'solution' | 'intuition_pdf' | 'solution_pdf'

export interface CourseSummary {
  name: string
  kind: Kind
  content: string
}

export type DownloadOperation = 'download:curl' | 'download:ytdlp' | 'download:material'
export type TimingOperation =
  | Step
  | 'summarize_materials'
  | 'assignment_intuition'
  | 'assignment_solution'
  | 'assignment_file_text'
  | 'merge_pdf'
  | 'merged_summarize'
  | DownloadOperation

export interface RateLimitInfo {
  limit: number | null
  used: number | null
  requested: number | null
  retryAfterSeconds: number | null
}

export interface RateLimitProgress {
  completed: number | null
  total: number | null
}

export type RunInitResult = { status: 'started' } | { status: 'busy' }

// `not_queued`: the lecture started or left the queue before the move landed.
export type MoveToFrontResult = { status: 'moved' } | { status: 'not_queued' }

export interface Selected {
  course: string
  lecture: string
  kind: Kind
}

export interface InFlightEntry {
  course: string
  // The assignment's name when `kind` is `assignment`, the merged PDF's file name when `merged`.
  lecture: string
  kind: StatusKind
  step: string
  startedAt: string
  // Merged runs only: another merge of the course holds the lock, so this one has not started.
  waiting?: boolean
  // Merged runs only: the parts' summed summary.pdf bytes the merge is sized by; null until the backend has fetched them.
  size?: number | null
  // Merged-summary runs only: the chain's step ids (`drive` absent when Drive is off) and the timing operation the current step is sized by.
  steps?: string[]
  operation?: TimingOperation | null
  // `assignment_file` runs only: the file being transcribed (the assignment's name is in `lecture`).
  file?: string
}

// How far an entry's trigger may take it: `full` is every remaining step, `audio` stops at audio.mp3.
export type RunDepth = 'full' | 'audio'

export interface QueueEntry {
  course: string
  lecture: string
  kind: Kind
  depth: RunDepth
}

// A heads-up from the backend that is not a failure (docs/ERROR-CODES.md `model_fallback`). `id`
// is unique across both status endpoints and increases.
export interface Notice {
  id: number
  code: string
  params: ErrorParams
}

export interface RunnerStatus {
  // lastError: an unexpected exception that aborted a sweep, not a step-level failure.
  runner: { running: boolean; total: number; done: number; lastError: ServiceFailure | null }
  inFlight: InFlightEntry[]
  // What the runner has left to take, in the order it will take them. In-memory server-side, so a
  // backend restart empties it and those lectures become "not queued".
  queue: QueueEntry[]
  // Courses with an overview generation pending or running.
  overviewRunning: string[]
  // Expected step-level failures per lecture, from any trigger; persists after the run ends.
  errors: Record<string, RunError>
  notices: Notice[]
}

// A lecture's last step failure; `step` is the backend's step name, `code`/`params` the protocol's (repo-root docs/ERROR-CODES.md).
// `provider` marks the Gemini or Groq quota hit; `blocked` a run-all stopped on another lecture's quota before calling that provider.
export interface RunError {
  step: string
  message: string
  code: string | null
  params: ErrorParams
  provider: 'gemini' | 'groq' | null
  blocked: boolean
  // Present only while an automatic Gemini retry waits.
  retry: RetryInfo | null
}

// A waiting auto retry: `attempt` of `of`, firing at the UTC instant `at` (ISO).
export interface RetryInfo {
  attempt: number
  of: number
  at: string
}

export type CoursePhase = 'extract' | 'analyze' | 'topics' | 'compile' | 'to_pdf'

export interface OverviewExtractor {
  slug: string
  title: string
  phases: CoursePhase[]
}

export interface CourseExtractorState {
  status: 'pending' | 'running' | 'done' | 'skipped' | 'error'
  message?: string
  code?: string | null
  params?: ErrorParams | null
  phase?: CoursePhase | null
  // ISO stamp of when this branch's phase chain began — one per chain, not per phase.
  startedAt?: string | null
  retry?: RetryInfo | null
}

export interface CourseStatus {
  running: boolean
  extractors: Record<string, CourseExtractorState>
  notices: Notice[]
}

export interface CourseFile {
  name: string
  size: number
  mtime: number
  // Set on {slug}.pdf when it rendered despite LaTeX errors but is still usable.
  warning?: string
}

// Non-fatal marker shown on a rendered PDF: bad render, or out of sync with its source.
export type PdfBadge = { kind: 'warning' | 'stale'; title: string }

export type OverviewRange = { start: string; end: string } | null

export type OverviewMetaRaw = Record<
  string /* slug */,
  { lectures: OverviewRange; recitations: OverviewRange; generated_at: string }
>

export type OverviewMeta = Record<
  string /* slug */,
  { lectures: OverviewRange; recitations: OverviewRange; generatedAt: string }
>

// One external binary as a service's `GET /tools` reports it: usable, or why not (docs/ERROR-CODES.md §lib/tools).
export type ToolStatus = 'ok' | { code: string; state: string; params: ErrorParams }
export type ToolReport = Record<string, ToolStatus>

// One part of a merged PDF, by the name and kind that locate its summary.
export interface MergedPart {
  name: string
  kind: Kind
}

export interface MergedPartInfo extends MergedPart {
  // ISO UTC mtime of the part's `summary.pdf` when it was merged.
  pdfMtime: string
  // The part's folder is still in the course.
  exists: boolean
}

// One stored merged PDF; `name` is the sanitized file stem every URL and `/status` key uses.
export interface MergedPdf {
  name: string
  title: string
  // ISO UTC.
  createdAt: string
  // A part's summary changed since the merge.
  stale: boolean
  // The Markdown snapshot the merge saved; a merge made before that has none and cannot be summarized.
  hasMarkdown: boolean
  // The merge's own summary PDF exists; `summaryMtime` is its epoch seconds, `summaryStale` that it is older than the merge.
  summaryPdf: boolean
  summaryMtime: number | null
  summaryStale: boolean
  parts: MergedPartInfo[]
}
