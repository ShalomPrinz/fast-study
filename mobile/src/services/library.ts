import type { Course, Kind, Lecture } from '@/types'

// The course tree and summaries as the phone shows them, read through the gateway's database routes
// (database/docs/API.md).

export const TREE_PATH = '/database/tree'

// A file as the tree lists it, which tells one write of it from another.
export interface FileVersion {
  size: number
  mtime: number
}

export type LectureId = Pick<LibraryLecture, 'course' | 'name' | 'kind'>

export interface LibraryLecture {
  course: string
  name: string
  kind: Kind
  hasSummary: boolean
  // The summary PDF's size and modification time, which key its copy on the phone; null while none.
  pdf: FileVersion | null
  // The same for `summary.md`, which the desktop's editor saves without rendering the PDF again.
  text: FileVersion | null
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

function versionOf(lecture: Lecture, name: 'summary.pdf' | 'summary.md'): FileVersion | null {
  const file = lecture.files[name]
  return file?.exists && file.size !== null && file.mtime !== null
    ? { size: file.size, mtime: file.mtime }
    : null
}

function toLecture(course: string, kind: Kind) {
  return (lecture: Lecture): LibraryLecture => ({
    course,
    name: lecture.name,
    kind,
    hasSummary: lecture.files['summary.md']?.exists ?? false,
    pdf: versionOf(lecture, 'summary.pdf'),
    text: versionOf(lecture, 'summary.md'),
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
export function lecturePath(lecture: LectureId, suffix: string): string {
  const base = `/database/courses/${encodeURIComponent(lecture.course)}/lectures/${encodeURIComponent(lecture.name)}/${suffix}`
  return lecture.kind === 'recitation' ? `${base}?kind=recitation` : base
}

// The summary PDF, which the gateway serves by this one file name.
export const pdfPath = (lecture: LectureId) => lecturePath(lecture, 'files/summary.pdf')

// The summary's Markdown, answered as `{content}`.
export const textPath = (lecture: LectureId) => lecturePath(lecture, 'summary')

const LECTURE_PATH = /^\/database\/courses\/([^/]+)\/lectures\/([^/]+)\/[^?]+(\?kind=recitation)?$/

// The lecture a `lecturePath` was built from, or null for any other path.
export function lectureOfPath(path: string): LectureId | null {
  const match = LECTURE_PATH.exec(path)
  if (!match) return null
  return {
    course: decodeURIComponent(match[1]),
    name: decodeURIComponent(match[2]),
    kind: match[3] ? 'recitation' : 'lecture',
  }
}

// Lectures from any courses, grouped by course in the tree's order; recitations stay apart.
export function groupByCourse(lectures: LibraryLecture[]): LibraryCourse[] {
  return [...new Set(lectures.map((lecture) => lecture.course))].sort(natural).map((name) => {
    const own = lectures.filter((lecture) => lecture.course === name).sort(newestFirst)
    return {
      name,
      lectures: own.filter((lecture) => lecture.kind === 'lecture'),
      recitations: own.filter((lecture) => lecture.kind === 'recitation'),
    }
  })
}
