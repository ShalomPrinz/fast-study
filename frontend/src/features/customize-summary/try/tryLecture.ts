import type { Course, Lecture, RunError, Selected, Stage, SummaryTry } from '@/types'
import { lectureTrack, recitationTrack, type TrackItem } from '@/shared/utils/courseTree'

export const summarizeStage = (lecture: Lecture): Stage | undefined =>
  lecture.progress.stages.find((s) => s.step === 'summarize')

/** The course's lectures and recitations that have something to summarize: a transcript, or materials alone. */
export function tryOptions(course: Course): TrackItem[] {
  return [...lectureTrack(course), ...recitationTrack(course)].filter(
    (l) => summarizeStage(l)?.ready,
  )
}

/** The lecture the card offers: the first of `wanted` that can be tried in the scope, else the first there is. */
export function pickLecture(
  courses: Course[],
  scope: string | null,
  wanted: (Selected | null)[],
): Selected | null {
  const offered = courses
    .filter((c) => scope === null || c.name === scope)
    .flatMap((c) => tryOptions(c).map((l) => ({ course: c.name, lecture: l.name, kind: l.kind })))
  for (const want of wanted) {
    const found = offered.find(
      (o) => o.course === want?.course && o.lecture === want.lecture && o.kind === want.kind,
    )
    if (found) return found
  }
  return offered[0] ?? null
}

export type ReplaceState = 'idle' | 'storing' | 'stored' | 'failed'

/** Where a replace this page started stands. The service keeps the try when storing failed; `error` is the
 *  lecture's own since the replace was accepted. A try that is gone counts as stored only when `stored` says the
 *  lecture's summary is its text, since a restart or a new recording empties it too. */
export function replaceState(
  started: boolean,
  status: SummaryTry['status'] | undefined,
  error: RunError | null,
  stored: boolean,
): ReplaceState {
  if (!started) return 'idle'
  if (status === 'none') return stored ? 'stored' : 'idle'
  return error?.step === 'summarize' ? 'failed' : 'storing'
}
