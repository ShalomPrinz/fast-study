import type { Kind } from '@/types'
import { parseLectureNumber } from '@/features/lectures/rename/nextName'

const natural = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true })

function compareLectureNames(a: string, b: string): number {
  const pa = parseLectureNumber(a)
  const pb = parseLectureNumber(b)
  if (pa && pb) return pa.n - pb.n || (pa.sub ?? 0) - (pb.sub ?? 0) || natural(a, b)
  // Names with no number sort after the numbered ones.
  if (pa) return -1
  if (pb) return 1
  return natural(a, b)
}

export function sortLectures<T extends { name: string }>(items: T[]): T[] {
  return [...items].sort((a, b) => compareLectureNames(a.name, b.name))
}

// A lectures-only course's one list: by number, a lecture before a recitation on the same number
// (Lecture 1, Recitation 1, Lecture 2), then sub; names with no number sort by name after them.
export function compareMerged(
  a: { name: string; kind: Kind },
  b: { name: string; kind: Kind },
): number {
  const pa = parseLectureNumber(a.name)
  const pb = parseLectureNumber(b.name)
  const rank = (kind: Kind) => (kind === 'lecture' ? 0 : 1)
  if (pa && pb) {
    return (
      pa.n - pb.n ||
      rank(a.kind) - rank(b.kind) ||
      (pa.sub ?? 0) - (pb.sub ?? 0) ||
      natural(a.name, b.name)
    )
  }
  if (pa) return -1
  if (pb) return 1
  return natural(a.name, b.name) || rank(a.kind) - rank(b.kind)
}
