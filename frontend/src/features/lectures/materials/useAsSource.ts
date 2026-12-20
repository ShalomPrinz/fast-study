import { RequestError } from '@/services/http'
import type { Kind } from '@/types'
import { isLectureRenameLocked } from '@/features/lectures/rename/renameLock'

// Whether "Use as source" must wait: a run is on the lecture or queued for it (it wipes derived files).
export function useAsSourceLocked(
  status: Parameters<typeof isLectureRenameLocked>[0],
  course: string,
  lecture: string,
  kind: Kind,
): boolean {
  return isLectureRenameLocked(status, course, lecture, kind)
}

// Whether a move-to-source refusal is "a source is already there", which the user confirms replacing.
// Temporary migration UI: docs/MIGRATIONS.md "Source-type materials".
export function needsReplaceConfirm(err: unknown): boolean {
  return err instanceof RequestError && err.code === 'source_exists'
}
