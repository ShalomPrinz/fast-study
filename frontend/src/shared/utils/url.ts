import type { AssignmentDocName, Kind, RunKind, CoursePhase } from '@/types'
import { ROUTES } from './routes'

// Percent-encodes every interpolated value, literals untouched (Hebrew names stay URL-safe).
// Invariant: never re-feed its output (or `lectureBase`) into another `path` — that double-encodes.
export function path(strings: TemplateStringsArray, ...values: unknown[]): string {
  let out = strings[0]
  for (let i = 0; i < values.length; i++) {
    out += encodeURIComponent(String(values[i])) + strings[i + 1]
  }
  return out
}

// `?kind=recitation` suffix for routes and API paths alike; lectures carry none.
export function kindQuery(kind: Kind | undefined): string {
  return kind === 'recitation' ? '?kind=recitation' : ''
}

// The audio routes' query: the kind plus the file's extension.
export function audioQuery(kind: Kind | undefined, ext: string): string {
  return `${kindQuery(kind)}${kind === 'recitation' ? '&' : '?'}ext=${encodeURIComponent(ext)}`
}

// /run/{step} query: the kind plus `fresh`, which has the backend delete the step's output under the lecture lock.
export function runStepQuery(kind: Kind | undefined, fresh?: boolean): string {
  const q = kindQuery(kind)
  return fresh ? `${q}${q ? '&' : '?'}fresh=true` : q
}

// Browser route for a lecture — note it differs from the API path below.
export function lectureRoute(course: string, lecture: string, kind: Kind | undefined): string {
  return path`/${course}/${lecture}` + kindQuery(kind)
}

// API path for a lecture: `/courses/{c}/lectures/{l}`. Already encoded — don't re-`path` it.
export function lectureBase(course: string, lecture: string): string {
  return path`/courses/${course}/lectures/${lecture}`
}

// Browser route for an assignment; four segments, so no lecture or overview URL can reach it.
export function assignmentRoute(course: string, assignment: string): string {
  return path`/course/${course}/assignment/${assignment}`
}

// Browser route for the editor of an assignment's generated doc.
export function assignmentEditorRoute(
  course: string,
  assignment: string,
  doc: AssignmentDocName,
): string {
  return `${assignmentRoute(course, assignment)}/edit/${doc}`
}

// API path for an assignment: `/courses/{c}/assignments/{a}`. Already encoded — don't re-`path` it.
export function assignmentBase(course: string, assignment: string): string {
  return path`/courses/${course}/assignments/${assignment}`
}

// `POST` here (re)starts one assignment file's Markdown transcription.
export function assignmentFileTranscribePath(
  course: string,
  assignment: string,
  file: string,
): string {
  return assignmentBase(course, assignment) + path`/files/${file}/transcribe`
}

// Browser route for a course overview; three segments so no `/:course/:lecture` URL can reach it.
export function courseRoute(course: string): string {
  return path`/course/${course}/overview`
}

// Browser routes for a course's merged PDFs: the history page and the create page; no `/:course/:lecture` URL reaches either.
export function mergedRoute(course: string): string {
  return path`/course/${course}/merged`
}

export function mergedNewRoute(course: string): string {
  return `${mergedRoute(course)}/new`
}

// One merged PDF's page, by its `MergedPdf.name`.
export function mergedItemRoute(course: string, name: string): string {
  return path`/course/${course}/merged/${name}`
}

// API path for a course's merged PDFs: `/courses/{c}/merged`. Already encoded — don't re-`path` it.
export function mergedBase(course: string): string {
  return path`/courses/${course}/merged`
}

// API path for a course's summary headings: `/courses/{c}/headings`. Already encoded.
export function headingsBase(course: string): string {
  return path`/courses/${course}/headings`
}

// The Downloads page's edit-source panel route for a course.
export function editSourceRoute(course: string): string {
  return path`/downloads/edit-source/${course}`
}

// Overview prefix, shared by the backend and database services.
export function courseOverviewBase(course: string): string {
  return path`/courses/${course}/overview`
}

// `DELETE /retry`: cancels a lecture's, recitation's or assignment's waiting auto retry.
export function retryPath(course: string, lecture: string, kind: RunKind): string {
  return path`/retry?course=${course}&lecture=${lecture}&kind=${kind}`
}

// `POST /retry/now`: fires the waiting retry immediately.
export function retryNowPath(course: string, lecture: string, kind: RunKind): string {
  return path`/retry/now?course=${course}&lecture=${lecture}&kind=${kind}`
}

// `POST /courses/{c}/overview/retry/now`: fires one extractor's waiting retry immediately.
export function overviewRetryNowPath(course: string, extractor: string): string {
  return courseOverviewBase(course) + path`/retry/now?extractor=${extractor}`
}

// `DELETE /courses/{c}/overview/retry`: cancels one extractor's waiting auto retry.
export function overviewRetryPath(course: string, extractor: string): string {
  return courseOverviewBase(course) + path`/retry?extractor=${extractor}`
}

// `?extractors=a,b`; empty selects all extractors server-side.
export function extractorsQuery(names?: string[]): string {
  return names?.length ? `?extractors=${names.map(encodeURIComponent).join(',')}` : ''
}

// /generate query: extractor CSV + start phase + skip_existing (continue, never overwrite).
export function overviewGenerateQuery(
  names?: string[],
  fromPhase?: CoursePhase,
  skipExisting?: boolean,
): string {
  let q = extractorsQuery(names)
  if (fromPhase) q += `${q ? '&' : '?'}from_phase=${fromPhase}`
  if (skipExisting) q += `${q ? '&' : '?'}skip_existing=true`
  return q
}

// Browser route of the summary-customizing page; no course is the settings all courses follow.
export function customizeSummaryRoute(course: string | null): string {
  return ROUTES.customizeSummary + courseQuery(course)
}

// API path of the summary-prompt settings of one course, or of all courses when null.
export function summaryPromptPath(course: string | null): string {
  return `/summary-prompt${courseQuery(course)}`
}

// Its own sections: `POST` without an id, `DELETE` with one.
export function summarySectionPath(course: string | null, id?: string): string {
  return `/summary-prompt/sections${id === undefined ? '' : path`/${id}`}${courseQuery(course)}`
}

function courseQuery(course: string | null): string {
  return course === null ? '' : path`?course=${course}`
}

// API path of a lecture's test summary, or of its `/pdf` or `/replace`.
export function summaryTryPath(
  course: string,
  lecture: string,
  kind: Kind,
  part: '' | '/pdf' | '/replace' = '',
): string {
  return `${lectureBase(course, lecture)}/summary-try${part}${kindQuery(kind)}`
}
