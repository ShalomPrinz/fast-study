import type { Course, RunKind } from '@/types'
import { lectureTrack, recitationTrack } from '@/shared/utils/courseTree'
import { timelineClass } from '@/features/lectures/study/studyProgress'

export interface FoldItem {
  name: string
  done: boolean
  kind: RunKind
}

export type FoldRow<T extends FoldItem> =
  | { type: 'item'; item: T; timeline: string }
  // `folded` is every item the summary stands for, in tree order.
  | { type: 'summary'; folded: T[]; timeline: string }

// An item's identity in the snapshot: a lectures-only track mixes lectures and recitations.
export const foldKey = (item: Pick<FoldItem, 'name' | 'kind'>) => `${item.kind}::${item.name}`

// The keys of everything done in `course`, recorded when its tree is shown.
export function doneSnapshot(
  course: Pick<Course, 'lectures' | 'recitations' | 'lectures_only' | 'assignments'>,
): Set<string> {
  const items: FoldItem[] = [
    ...lectureTrack(course),
    ...recitationTrack(course),
    ...course.assignments.map((a) => ({ ...a, kind: 'assignment' as const })),
  ]
  return new Set(items.filter((i) => i.done).map(foldKey))
}

// The snapshot after `kind`'s item `from` is renamed `to`: a folded item stays folded, any other stays out.
export function renameInSnapshot(
  snapshot: ReadonlySet<string>,
  kind: RunKind,
  from: string,
  to: string,
): ReadonlySet<string> {
  const old = foldKey({ kind, name: from })
  if (!snapshot.has(old)) return snapshot
  const next = new Set(snapshot)
  next.delete(old)
  next.add(foldKey({ kind, name: to }))
  return next
}

// A track's rows: each item done at the snapshot and still done folds into one summary row at the first
// one's place (all of them shown after it when `expanded`). The timeline runs over the visible rows, the
// summary counting as done; `pending` placeholder rows follow them, never folded, and get timeline classes too.
export function foldTrack<T extends FoldItem>(
  items: T[],
  snapshot: ReadonlySet<string>,
  expanded: boolean,
  pending = 0,
): { rows: FoldRow<T>[]; pending: string[] } {
  const folded = items.filter((i) => i.done && snapshot.has(foldKey(i)))
  const rows: ({ type: 'item'; item: T } | { type: 'summary'; folded: T[] })[] = []
  let summarized = false
  for (const item of items) {
    const isFolded = folded.includes(item)
    if (isFolded && !summarized) {
      rows.push({ type: 'summary', folded })
      summarized = true
    }
    if (!isFolded || expanded) rows.push({ type: 'item', item })
  }
  const first = rows.findIndex((r) => r.type === 'item' && !r.item.done)
  const current = first === -1 ? rows.length - 1 : first
  const count = rows.length + pending
  return {
    rows: rows.map((r, i) => ({ ...r, timeline: timelineClass(i, count, current) }) as FoldRow<T>),
    pending: Array.from({ length: pending }, (_, i) =>
      timelineClass(rows.length + i, count, current),
    ),
  }
}
