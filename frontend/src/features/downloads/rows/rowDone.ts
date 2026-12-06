import type { Course } from '@/types'
import type { Item } from '@/services/autoDownloader'
import { hasResource } from '@/features/downloads/existingItems'
import { recognisedByRef } from '@/features/downloads/recordings/recordingGroups'
import { resolveRow } from '@/features/downloads/session/RowEditsContext'
import type { RowEdit, RowLock } from '@/features/downloads/session/RowEditsContext'

// Whether a row's recording is already in the course: stored by its source, or under its suggested
// name — never the typed one, so the answer holds still while the user retypes the target.
export function rowDone(
  item: Item,
  edit: RowEdit | undefined,
  lock: RowLock | undefined,
  courses: Course[],
  course: string,
): boolean {
  const { name, kind } = resolveRow(item, { kind: edit?.kind }, courses, course, lock)
  return recognisedByRef(item, courses, course) || hasResource(item, name, kind, courses, course)
}

// How many of a section's or playlist's recordings are in the course. A playlist stands for its
// fetched children and, unfetched, for no recording at all.
export function inCourseCount(
  items: readonly Item[],
  childrenOf: (ref: string) => readonly Item[] | null,
  isDone: (item: Item) => boolean,
): number {
  return items.reduce(
    (n, item) =>
      n +
      (item.expandable ? (childrenOf(item.ref)?.filter(isDone).length ?? 0) : isDone(item) ? 1 : 0),
    0,
  )
}
