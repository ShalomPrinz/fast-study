import type { Kind, RunnerStatus } from '@/types'
import type { DownloadJob } from '@/services/downloadServer'
import { sameName } from '@/shared/utils/courseTree'
import { inFlightKey } from '@/shared/utils/inFlightKey'

type RunSnapshot = Pick<RunnerStatus, 'inFlight' | 'queue' | 'overviewRunning'> | null

// Queued counts too: the runner takes a queue entry by the name it was queued under, so a rename
// before it starts sends the run to a folder that no longer exists.
function spokenFor(status: RunSnapshot) {
  return [...(status?.queue ?? []), ...(status?.inFlight ?? [])]
}

/** Whether renaming this lecture/recitation must wait: a run is on it or waiting for it. */
export function isLectureRenameLocked(
  status: RunSnapshot,
  course: string,
  lecture: string,
  kind: Kind,
): boolean {
  return spokenFor(status).some(
    (e) => e.course === course && e.kind === kind && sameName(e.lecture, lecture),
  )
}

/** Whether renaming this course must wait: any of its lectures, or its overview, is running or queued. */
export function isCourseRenameLocked(status: RunSnapshot, course: string): boolean {
  return (
    !!status?.overviewRunning.includes(course) || spokenFor(status).some((e) => e.course === course)
  )
}

/** Whether a run is executing this lecture/recitation now, as opposed to waiting in the queue. */
export function isLectureRunning(
  status: RunSnapshot,
  course: string,
  lecture: string,
  kind: Kind,
): boolean {
  const key = inFlightKey(course, lecture, kind)
  return (status?.inFlight ?? []).some((e) => inFlightKey(e.course, e.lecture, e.kind) === key)
}

/** Whether renaming this assignment must wait: a guide run or a file's text extraction on it, or a download into it, is running or queued. */
export function isAssignmentRenameLocked(
  status: RunSnapshot,
  jobs: readonly DownloadJob[],
  course: string,
  assignment: string,
): boolean {
  const busy = (status?.inFlight ?? []).some(
    (e) =>
      e.course === course &&
      e.lecture === assignment &&
      (e.kind === 'assignment' || e.kind === 'assignment_file'),
  )
  return (
    busy ||
    jobs.some(
      (j) =>
        j.media === 'assignment' &&
        j.course === course &&
        j.lecture === assignment &&
        (j.status === 'queued' || j.status === 'running'),
    )
  )
}
