import type {
  Course,
  Step,
  RunInitResult,
  MoveToFrontResult,
  TimingStats,
  TimingOperation,
  Kind,
  RunKind,
  AssignmentStep,
  RunnerStatus,
  OverviewExtractor,
  CoursePhase,
  CourseStatus,
  ToolReport,
  Notice,
  MergedPart,
} from '@/types'
import type {
  AutoRemoveSweep,
  ExtractorList,
  FileTextStarted,
  OverviewStatus,
  RetryCancelled,
  RetryFired,
  RunAllIdle,
  RunAllStarted,
  RunNotice,
  StatusReply,
  SummaryPrompt,
  SummaryPromptPatch,
  SummarySectionAdded,
  SummaryTry,
  SupportedMaterials,
  ToolsReply,
} from '@/generated/backend'
import {
  kindQuery,
  path,
  lectureBase,
  assignmentBase,
  runStepQuery,
  courseOverviewBase,
  overviewGenerateQuery,
  mergedBase,
  retryPath,
  assignmentFileTranscribePath,
  retryNowPath,
  overviewRetryNowPath,
  overviewRetryPath,
  summaryPromptPath,
  summarySectionPath,
  summaryTryPath,
} from '@/shared/utils/url'
import { createClient } from './http'
import { BACKEND_URL } from './runtime'

const backend = createClient(BACKEND_URL, 'backend service')

// The course tree with each lecture's `progress` on it, from one read of the disk.
export async function fetchTree(): Promise<Course[]> {
  return backend.get<Course[]>('/tree')
}

export async function runStep(
  course: string,
  lecture: string,
  step: Step,
  kind?: Kind,
  fresh?: boolean,
): Promise<RunInitResult> {
  return backend.post<RunInitResult>(
    `${lectureBase(course, lecture)}/run/${step}${runStepQuery(kind, fresh)}`,
  )
}

// Re-asks Gemini where the summary's graphs are and crops them; answers `busy` while the lecture runs.
export async function runFigures(
  course: string,
  lecture: string,
  kind?: Kind,
): Promise<RunInitResult> {
  return backend.post<RunInitResult>(
    `${lectureBase(course, lecture)}/run/figures${kindQuery(kind)}`,
  )
}

// Gets one assignment file's text: a PDF starts a Gemini run (`force` re-runs it whatever its state), other types
// are converted inline (`done`); the status refresh shows the rest.
export async function transcribeAssignmentFile(
  course: string,
  assignment: string,
  file: string,
  force?: boolean,
): Promise<FileTextStarted> {
  return backend.post(
    assignmentFileTranscribePath(course, assignment, file) + (force ? '?force=true' : ''),
  )
}

// Starts an assignment's doc generation or PDF re-render; `fresh` applies to `*_pdf` only.
export async function runAssignmentStep(
  course: string,
  assignment: string,
  step: AssignmentStep,
  fresh?: boolean,
): Promise<RunInitResult> {
  return backend.post<RunInitResult>(
    `${assignmentBase(course, assignment)}/run/${step}${fresh ? '?fresh=true' : ''}`,
  )
}

export async function runPipeline(
  course: string,
  lecture: string,
  kind?: Kind,
): Promise<RunInitResult> {
  return backend.post<RunInitResult>(`${lectureBase(course, lecture)}/pipeline${kindQuery(kind)}`)
}

// Moves a queued lecture to the head of the runner's queue; a real move arrives over SSE.
export async function moveToFront(
  course: string,
  lecture: string,
  kind?: Kind,
): Promise<MoveToFrontResult> {
  return backend.post<MoveToFrontResult>(
    `${lectureBase(course, lecture)}/queue/front${kindQuery(kind)}`,
  )
}

// Tells the backend a video landed on disk; auto-run policy (AUTO_RUN) decides what happens next.
export async function reportVideoArrived(
  course: string,
  lecture: string,
  kind?: Kind,
): Promise<void> {
  await backend.post(`${lectureBase(course, lecture)}/video-arrived${kindQuery(kind)}`)
}

// Waits for the backend's boot probe of ffmpeg, pandoc and tectonic, so it may take a second or more.
export async function fetchBackendTools(): Promise<ToolReport> {
  return (await backend.get<ToolsReply>('/tools')).tools
}

// The file extensions Gemini can read, lower-case and dot-less.
export async function fetchSupportedMaterials(): Promise<string[]> {
  return (await backend.get<SupportedMaterials>('/materials/supported')).extensions
}

export async function fetchTimingStats(
  operation: TimingOperation,
  fileSizeBytes: number,
): Promise<TimingStats> {
  return backend.get<TimingStats>(`/timing/${operation}?file_size_bytes=${fileSizeBytes}`)
}

function normalizeNotices(raw: RunNotice[] | undefined): Notice[] {
  return (raw ?? []).map((n) => ({ id: n.id, code: n.code, params: n.params ?? {} }))
}

function normalizeRunner(raw: StatusReply): RunnerStatus {
  return {
    runner: {
      running: raw.runner.running,
      total: raw.runner.total,
      done: raw.runner.done,
      lastError: raw.runner.last_error,
    },
    inFlight: (raw.in_flight ?? []).map((e) => ({
      course: e.course,
      lecture: e.lecture,
      kind: e.kind,
      step: e.step,
      startedAt: e.started_at,
      waiting: e.waiting ?? false,
      size: e.size ?? null,
      steps: e.steps,
      operation: e.operation ?? null,
      file: e.file,
    })),
    queue: raw.queue ?? [],
    notices: normalizeNotices(raw.notices),
    overviewRunning: raw.overview_running ?? [],
    errors: Object.fromEntries(
      Object.entries(raw.errors ?? {}).map(([key, e]) => [
        key,
        {
          step: e.step,
          message: e.message,
          code: e.code ?? null,
          params: e.params ?? {},
          provider: e.provider ?? null,
          blocked: e.blocked ?? false,
          retry: e.retry ?? null,
        },
      ]),
    ),
  }
}

export async function runAll(): Promise<RunnerStatus | 'empty_queue' | 'all_in_flight'> {
  const raw = await backend.post<RunAllStarted | RunAllIdle>('/run-all')
  if (raw.status !== 'started') return raw.status
  return normalizeRunner(raw)
}

// Lecture counts from one auto-remove sweep: files deleted, skipped over a file open elsewhere,
// left to their own run's end (mid-run), and failed otherwise.
export type { AutoRemoveSweep }

/** Applies the live auto-remove rule to every existing lecture; awaited, so it answers the counts. */
export async function applyAutoRemove(): Promise<AutoRemoveSweep> {
  return backend.post<AutoRemoveSweep>('/auto-remove/apply')
}

export async function fetchRunnerStatus(): Promise<RunnerStatus> {
  return normalizeRunner(await backend.get<StatusReply>('/status'))
}

/** Drops a waiting auto retry and leaves the error; `lecture` is the assignment name for that kind. */
export async function cancelRetry(
  course: string,
  lecture: string,
  kind: RunKind,
): Promise<RetryCancelled> {
  return backend.delete<RetryCancelled>(retryPath(course, lecture, kind))
}

/** Drops an overview extractor's waiting auto retry. */
export async function cancelOverviewRetry(
  course: string,
  extractor: string,
): Promise<RetryCancelled> {
  return backend.delete<RetryCancelled>(overviewRetryPath(course, extractor))
}

/** Fires a waiting auto retry immediately; `lecture` is the assignment name for that kind. */
export async function runRetryNow(
  course: string,
  lecture: string,
  kind: RunKind,
): Promise<RetryFired> {
  return backend.post<RetryFired>(retryNowPath(course, lecture, kind))
}

/** Fires an overview extractor's waiting auto retry immediately. */
export async function runOverviewRetryNow(course: string, extractor: string): Promise<RetryFired> {
  return backend.post<RetryFired>(overviewRetryNowPath(course, extractor))
}

export async function fetchOverviewExtractors(): Promise<OverviewExtractor[]> {
  const raw = await backend.get<ExtractorList>('/overview/extractors')
  return raw.extractors.map((e) => ({ slug: e.slug, title: e.title, phases: e.phases ?? [] }))
}

export async function runOverview(
  course: string,
  extractors?: string[],
  fromPhase?: CoursePhase,
  skipExisting?: boolean,
): Promise<RunInitResult> {
  return backend.post<RunInitResult>(
    courseOverviewBase(course) +
      '/generate' +
      overviewGenerateQuery(extractors, fromPhase, skipExisting),
  )
}

export async function fetchCourseStatus(course: string): Promise<CourseStatus> {
  const raw = await backend.get<OverviewStatus>(courseOverviewBase(course) + '/status')
  return {
    running: raw.running,
    notices: normalizeNotices(raw.notices),
    extractors: Object.fromEntries(
      Object.entries(raw.extractors ?? {}).map(([slug, { started_at, ...rest }]) => [
        slug,
        { ...rest, startedAt: started_at ?? null },
      ]),
    ),
  }
}

/** Starts summarizing a merge; refusals throw coded. */
export async function summarizeMerged(course: string, name: string): Promise<RunInitResult> {
  return backend.post<RunInitResult>(mergedBase(course) + path`/${name}/summarize`)
}

/** Drops a merge summary's waiting auto retry and leaves the error. */
export async function cancelMergedSummaryRetry(
  course: string,
  name: string,
): Promise<RetryCancelled> {
  return backend.delete<RetryCancelled>(mergedBase(course) + path`/${name}/summarize/retry`)
}

/** Fires a merge summary's waiting auto retry immediately. */
export async function runMergedSummaryRetryNow(course: string, name: string): Promise<RetryFired> {
  return backend.post<RetryFired>(mergedBase(course) + path`/${name}/summarize/retry/now`)
}

/** Starts a merge of the chosen parts, in order, into the course's merged PDF `title`; refusals throw coded. */
export async function createMergedPdf(
  course: string,
  title: string,
  parts: MergedPart[],
  overwrite: boolean,
): Promise<RunInitResult> {
  return backend.post<RunInitResult>(mergedBase(course), { json: { title, parts, overwrite } })
}

/** The summary-prompt settings of one course, or those all courses follow when null. */
export async function fetchSummaryPrompt(course: string | null): Promise<SummaryPrompt> {
  return backend.get<SummaryPrompt>(summaryPromptPath(course))
}

/** Changes the sent fields only; null returns one to what the scope follows. */
export async function patchSummaryPrompt(
  course: string | null,
  patch: SummaryPromptPatch,
): Promise<SummaryPrompt> {
  return backend.patch<SummaryPrompt>(summaryPromptPath(course), { json: patch })
}

/** Adds the user's own section at the end of the scope. */
export async function addSummarySection(
  course: string | null,
  section: { title: string; text: string },
): Promise<SummarySectionAdded> {
  return backend.post<SummarySectionAdded>(summarySectionPath(course), { json: section })
}

export async function deleteSummarySection(
  course: string | null,
  id: string,
): Promise<SummaryPrompt> {
  return backend.delete<SummaryPrompt>(summarySectionPath(course, id))
}

/** Writes a test summary under the settings saved now; the lecture's own stays as it is. */
export async function startSummaryTry(
  course: string,
  lecture: string,
  kind: Kind,
): Promise<RunInitResult> {
  return backend.post<RunInitResult>(summaryTryPath(course, lecture, kind))
}

export async function fetchSummaryTry(
  course: string,
  lecture: string,
  kind: Kind,
): Promise<SummaryTry> {
  return backend.get<SummaryTry>(summaryTryPath(course, lecture, kind))
}

/** The test summary's rendered PDF, for the page's own viewer. */
export function summaryTryPdfUrl(course: string, lecture: string, kind: Kind): string {
  return backend.url(summaryTryPath(course, lecture, kind, '/pdf'))
}

/** Makes the test summary the lecture's own; the run then shows on `/status`. */
export async function replaceWithSummaryTry(
  course: string,
  lecture: string,
  kind: Kind,
): Promise<RunInitResult> {
  return backend.post<RunInitResult>(summaryTryPath(course, lecture, kind, '/replace'))
}

/** Drops the test summary, running or done. */
export async function dropSummaryTry(course: string, lecture: string, kind: Kind): Promise<void> {
  await backend.delete(summaryTryPath(course, lecture, kind))
}
