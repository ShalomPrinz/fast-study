import type { Course, Kind, Lecture } from '@/types'

// The course tree and summaries as the phone shows them, read through the gateway's database routes
// (database/docs/API.md).

export const TREE_PATH = '/database/tree'

export interface LibraryLecture {
  course: string
  name: string
  kind: Kind
  hasSummary: boolean
  // The Drive copy of the summary PDF, when one was uploaded and its link is https.
  driveUrl: string | null
}

export interface LibraryCourse {
  name: string
  // Newest first; recitations join the lectures in a lectures-only course.
  lectures: LibraryLecture[]
  recitations: LibraryLecture[]
}

const natural = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true })

function driveUrlOf(lecture: Lecture): string | null {
  const url = lecture.files['drive_url.txt']?.url
  return url && url.startsWith('https://') ? url : null
}

function toLecture(course: string, kind: Kind) {
  return (lecture: Lecture): LibraryLecture => ({
    course,
    name: lecture.name,
    kind,
    hasSummary: lecture.files['summary.md']?.exists ?? false,
    driveUrl: driveUrlOf(lecture),
  })
}

// Lecture names carry their number ("Lecture 12"), so a descending natural sort puts the newest first.
const newestFirst = (a: LibraryLecture, b: LibraryLecture) => natural(b.name, a.name)

export function libraryOf(tree: Course[]): LibraryCourse[] {
  return [...tree]
    .sort((a, b) => natural(a.name, b.name))
    .map((course) => {
      const lectures = course.lectures.map(toLecture(course.name, 'lecture'))
      const recitations = course.recitations.map(toLecture(course.name, 'recitation'))
      return course.lectures_only
        ? {
            name: course.name,
            lectures: [...lectures, ...recitations].sort(newestFirst),
            recitations: [],
          }
        : {
            name: course.name,
            lectures: lectures.sort(newestFirst),
            recitations: recitations.sort(newestFirst),
          }
    })
}

// `/database/courses/{c}/lectures/{l}/<suffix>`, `?kind=recitation` for a recitation.
export function lecturePath(lecture: LibraryLecture, suffix: string): string {
  const base = `/database/courses/${encodeURIComponent(lecture.course)}/lectures/${encodeURIComponent(lecture.name)}/${suffix}`
  return lecture.kind === 'recitation' ? `${base}?kind=recitation` : base
}

export interface SummaryBody {
  content: string
  hasOriginal: boolean
}

// A figure link the phone can show: `figures/figN.<image>`, angle brackets and `./` aside. A PDF
// figure is vector and shows only in the PDF; any other target is dropped, as the PDF render does.
const FIGURE = /^figures\/(fig\d+\.(png|jpe?g|gif|pdf))$/

export type FigureTarget = { name: string; pdf: boolean } | null

export function figureOf(src: string): FigureTarget {
  let target = src.startsWith('<') && src.endsWith('>') ? src.slice(1, -1) : src
  while (target.startsWith('./')) target = target.slice(2)
  const match = FIGURE.exec(target)
  if (!match) return null
  return { name: match[1], pdf: match[2] === 'pdf' }
}
