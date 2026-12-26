import { t } from '@lingui/core/macro'
import type { Course, Kind } from '@/types'

const KW = 'lecture|lec|lesson|session|class|recitation|tutorial|הרצאה|שיעור|תרגול|תרגיל|מפגש'
// The first keyword followed by a number wins; else a short number ending the name. Mirrored in the extension and mobile's lectureOrder.ts.
const KEY = new RegExp(
  `^(.*?(?<![\\p{L}\\p{N}])(?:${KW}))\\s*#?\\s*(\\d+)(?:\\.(\\d+))?(?!\\d)`,
  'iu',
)
const END = /^(.*?)(?<![\d.])(\d{1,3})(?:\.(\d+))?\s*$/u

export interface LectureNumber {
  prefix: string
  n: number
  sub: number | null
}

// The one reading of a name's session number; null when the name carries none.
export function parseLectureNumber(name: string): LectureNumber | null {
  const m = name.match(KEY) ?? name.match(END)
  if (!m) return null
  const prefix = m[1].trim()
  // A bare number is not a lecture name; a nameless prefix would leak a leading space into new names.
  if (!prefix) return null
  return { prefix, n: parseInt(m[2], 10), sub: m[3] ? parseInt(m[3], 10) : null }
}

export interface LatestName {
  name: string
  prefix: string
  n: number
  sub: number
}

// The newest name in a list — highest number, then highest sub. Array order is ignored, so listing
// order can't change the answer. Null when none parse; recitations have no sub-sessions.
export function latestName(names: string[], kind: Kind): LatestName | null {
  const parsed = names
    .map((name) => ({ name, p: parseLectureNumber(name) }))
    .filter((x) => x.p && !(kind === 'recitation' && x.p.sub !== null))
    .map(({ name, p }) => ({ name, prefix: p!.prefix, n: p!.n, sub: p!.sub ?? 0 }))
  if (!parsed.length) return null
  return parsed.reduce((a, b) => (a.n > b.n || (a.n === b.n && a.sub > b.sub) ? a : b))
}

// The prefix a course already uses for a kind, so a new name copies its language. Null when the
// course is unknown or nothing in it parses.
export function sessionPrefix(courses: Course[], courseName: string, kind: Kind): string | null {
  const course = courses.find((c) => c.name === courseName)
  if (!course) return null
  const items = kind === 'recitation' ? (course.recitations ?? []) : course.lectures
  return (
    latestName(
      items.map((i) => i.name),
      kind,
    )?.prefix ?? null
  )
}

// The fallback for a course with nothing to copy. Its own `directory name` msgid, since it lands on
// disk and must not change when a translator shortens the identical button label.
export function fallbackPrefix(kind: Kind): string {
  return kind === 'recitation'
    ? t({ message: 'Recitation', context: 'directory name' })
    : t({ message: 'Lecture', context: 'directory name' })
}

// These become directory names under DATA_ROOT, so they follow the course's own naming rather than
// any fixed language; only a course with nothing to copy falls back to the UI locale's wording.
// A lectures-only course numbers on past its recitations too: the newest item in merged order
// (number, lecture before recitation, sub) decides, and the prefix always comes from the lectures.
function suggestLectureName(courses: Course[], courseName: string): string {
  const course = courses.find((c) => c.name === courseName)
  if (!course) return ''
  const lectures = latestName(
    course.lectures.map((l) => l.name),
    'lecture',
  )
  const prefix = lectures?.prefix ?? fallbackPrefix('lecture')
  const recitation = course.lectures_only
    ? latestName(
        (course.recitations ?? []).map((r) => r.name),
        'recitation',
      )
    : null
  // On a tie the recitation is newest: it lists after every lecture of its number, subs included.
  if (recitation && (!lectures || recitation.n >= lectures.n))
    return `${prefix} ${recitation.n + 1}`
  if (!lectures) return `${fallbackPrefix('lecture')} 1`
  if (lectures.sub === 1) return `${prefix} ${lectures.n}.2`
  return `${prefix} ${lectures.n + 1}`
}

function suggestRecitationName(courses: Course[], courseName: string): string {
  const course = courses.find((c) => c.name === courseName)
  if (!course) return `${fallbackPrefix('recitation')} 1`
  const latest = latestName(
    (course.recitations ?? []).map((l) => l.name),
    'recitation',
  )
  return latest ? `${latest.prefix} ${latest.n + 1}` : `${fallbackPrefix('recitation')} 1`
}

export function suggestName(courses: Course[], courseName: string, kind: Kind): string {
  return kind === 'recitation'
    ? suggestRecitationName(courses, courseName)
    : suggestLectureName(courses, courseName)
}
