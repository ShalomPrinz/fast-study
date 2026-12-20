import type { Course, InFlightEntry, Kind, QueueEntry, RunError } from '@/types'
import type { StatusNodeState } from '@/shared/components/StatusNode'
import { isFiguresError, isQuotaError } from '@/shared/utils/runError'
import { serviceErrorText } from '@/shared/i18n/serviceErrors'
import { holdsFile, isLectureComplete } from '@/shared/utils/lectureProgress'
import { inFlightKey } from '@/shared/utils/inFlightKey'

export interface PendingLecture {
  course: string
  lecture: string
  kind: Kind
}

/** Lectures with a video (on disk or removed) and no final output that nothing is scheduled to pick up. The backend
 *  never reports these — the tree is already in memory, and the queue is what it lacks. */
export function notQueued(
  courses: Course[],
  queue: Pick<QueueEntry, 'course' | 'lecture' | 'kind'>[],
  inFlight: InFlightEntry[],
  driveEnabled: boolean,
): PendingLecture[] {
  const spokenFor = new Set(
    [...queue, ...inFlight].map((e) => inFlightKey(e.course, e.lecture, e.kind)),
  )
  const out: PendingLecture[] = []
  for (const course of courses) {
    const groups: [Kind, typeof course.lectures][] = [
      ['lecture', course.lectures],
      ['recitation', course.recitations],
    ]
    for (const [kind, lectures] of groups) {
      for (const lecture of lectures) {
        // A removed video or an original audio still counts, as the backend's `scan_pending` reads it.
        if (!holdsFile(lecture, 'video.mp4') && !lecture.sourceIsAudio) continue
        if (isLectureComplete(lecture, driveEnabled)) continue
        if (spokenFor.has(inFlightKey(course.name, lecture.name, kind))) continue
        out.push({ course: course.name, lecture: lecture.name, kind })
      }
    }
  }
  return out
}

/** A not-queued row's glyph: the lecture's last error (failed, or quota on a provider limit), else pending. */
export function notQueuedState(
  errors: Record<string, RunError>,
  item: PendingLecture,
): StatusNodeState {
  const error = errors[inFlightKey(item.course, item.lecture, item.kind)]
  if (!error || isFiguresError(error)) return 'pending'
  return isQuotaError(error.code) ? 'quota' : 'failed'
}

/** A not-queued row's glyph tooltip: the lecture's last error text, as the lecture page shows it. */
export function notQueuedTitle(
  errors: Record<string, RunError>,
  item: PendingLecture,
): string | undefined {
  const error = errors[inFlightKey(item.course, item.lecture, item.kind)]
  return error && !isFiguresError(error) ? serviceErrorText(error) : undefined
}

/** The queue rows "Run these now" shows before `/run-all` answers: the not-queued rows, in order, at full depth. */
export function optimisticQueue(pending: PendingLecture[]): QueueEntry[] {
  return pending.map((p) => ({ ...p, depth: 'full' }))
}
