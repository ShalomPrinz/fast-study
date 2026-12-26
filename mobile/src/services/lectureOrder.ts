import type { Kind } from '@/types'

// The desktop's order of a course's lectures (frontend's shared/utils/nextName.ts and lectureSort.ts),
// written again since no frontend/ runtime code reaches the app: Home's current lecture depends on it.

export const natural = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true })

const KW = 'lecture|lec|lesson|session|class|recitation|tutorial|הרצאה|שיעור|תרגול|תרגיל|מפגש'
// The first keyword followed by a number wins; else a short number ending the name.
const KEY = new RegExp(
  `^(.*?(?<![\\p{L}\\p{N}])(?:${KW}))\\s*#?\\s*(\\d+)(?:\\.(\\d+))?(?!\\d)`,
  'iu',
)
const END = /^(.*?)(?<![\d.])(\d{1,3})(?:\.(\d+))?\s*$/u

function numberOf(name: string): { n: number; sub: number } | null {
  const match = name.match(KEY) ?? name.match(END)
  // A bare number is no lecture number.
  if (!match?.[1].trim()) return null
  return { n: parseInt(match[2], 10), sub: match[3] ? parseInt(match[3], 10) : 0 }
}

interface Item {
  name: string
  kind: Kind
}

// By number, a lecture before a recitation on the same one, then by sub-number; names with none come last.
export function compareLectures(a: Item, b: Item): number {
  const [x, y] = [numberOf(a.name), numberOf(b.name)]
  const byKind = Number(a.kind === 'recitation') - Number(b.kind === 'recitation')
  if (x && y) return x.n - y.n || byKind || x.sub - y.sub || natural(a.name, b.name)
  if (x || y) return x ? -1 : 1
  return natural(a.name, b.name) || byKind
}
