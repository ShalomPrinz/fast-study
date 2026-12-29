// Imports nothing from `@/`: `mobile/` imports this file type-only under its own tsconfig.
import type { RefObject } from 'react'
import type {
  CoursePhase,
  ErrorParams,
  LectureProgress,
  QueuedLecture as QueueEntry,
  RetryInfo,
  StatusKind,
  TimingOperation,
  ToolsReply,
} from './generated/backend'
import type {
  AssignmentDocs,
  FileStatus,
  Kind,
  MaterialInfo,
  OverviewSpan,
  RemovableFile,
  StoredCourse,
  StoredLecture,
  TranscribePartial,
} from './generated/database'

// The services' own shapes, generated from what each declares (docs/SERVICES.md §Wire types). Below them, by hand,
// are the window's own: the camelCase views `services/` builds, and what a Node service or the UI alone knows.
export type {
  CoursePhase,
  ErrorParams,
  ExtractorInfo as OverviewExtractor,
  LectureProgress,
  MovedToFront as MoveToFrontResult,
  QueuedLecture as QueueEntry,
  RetryInfo,
  RunStarted as RunInitResult,
  Stage,
  StatusKind,
  Step,
  SummaryPages,
  SummaryPrompt,
  SummaryPromptPatch,
  SummarySection,
  TimingOperation,
  TimingStats,
  ToolStatus,
} from './generated/backend'
export type {
  Assignment,
  AssignmentDocInfo,
  AssignmentFile,
  AssignmentLecture,
  CourseFile,
  CourseSummary,
  FileInfo,
  FileStatus,
  Kind,
  MaterialInfo,
  RemovableFile,
  SourceAudio,
  StoredLecture,
  TranscribePartial,
} from './generated/database'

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

export type FileName = keyof FileStatus

export type LectureDerived = {
  files: FileStatus | null
  materials: MaterialInfo[]
  transcribePartial: TranscribePartial | null
  removed: RemovableFile[]
}

// A lecture as the backend's `/tree` serves it: the database's, which the phone reads bare, plus where it stands.
export interface Lecture extends StoredLecture {
  progress: LectureProgress
}

export type AssignmentDocName = keyof AssignmentDocs

export interface Course<L extends StoredLecture = Lecture> extends Omit<
  StoredCourse,
  'lectures' | 'recitations'
> {
  lectures: L[]
  recitations: L[]
}

// The runner also runs assignments, keyed by name in the lecture slot; they are never queued.
export type RunKind = Kind | 'assignment'
export type AssignmentStep = 'intuition' | 'solution' | 'intuition_pdf' | 'solution_pdf'

export type DownloadOperation = Extract<TimingOperation, `download:${string}`>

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
  // Merge and merge-summary runs only: another run of the course holds the lock, so this one has not started.
  waiting?: boolean
  // The bytes the run's ETA is sized by; null until they are known, and for a lecture's or assignment's run.
  size?: number | null
  // Merge-summary runs only: the chain's step ids, `drive` absent when Drive is off.
  steps?: string[]
  // The timing bucket of the current step, where the step's name is not one.
  operation?: TimingOperation | null
  // `assignment_file` runs only: the file being transcribed (the assignment's name is in `lecture`).
  file?: string
}

export type RunDepth = QueueEntry['depth']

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

// Non-fatal marker shown on a rendered PDF: bad render, or out of sync with its source.
export type PdfBadge = { kind: 'warning' | 'stale'; title: string }

export type OverviewRange = OverviewSpan | null

export type OverviewMeta = Record<
  string /* slug */,
  { lectures: OverviewRange; recitations: OverviewRange; generatedAt: string }
>

export type ToolReport = ToolsReply['tools']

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
