import { textPath, type LibraryCourse, type LibraryLecture } from '@/services/library'
import { libraryCourses, savedState, type PhoneCopies } from '@/services/offline'

// What the Offline page and its Clean screen list and tick, apart from the markup so it can be tested.

export interface PickRow {
  lecture: LibraryLecture
  // Its `textPath`, as a set of ticks holds it.
  key: string
  // Nothing to do for a 'saved' one: it shows a check in place of its checkbox.
  state: 'open' | 'newer' | 'saved'
}

export interface PickCourse {
  name: string
  lectures: PickRow[]
  recitations: PickRow[]
}

export const rowsOf = (course: PickCourse) => [...course.lectures, ...course.recitations]

const coursesOf = (
  courses: LibraryCourse[],
  row: (lecture: LibraryLecture) => PickRow['state'] | null,
): PickCourse[] => {
  const rows = (lectures: LibraryLecture[]) =>
    lectures.flatMap((lecture) => {
      const state = row(lecture)
      return state ? [{ lecture, key: textPath(lecture), state }] : []
    })
  return courses
    .map(({ name, lectures, recitations }) => ({
      name,
      lectures: rows(lectures),
      recitations: rows(recitations),
    }))
    .filter((course) => rowsOf(course).length > 0)
}

// The tree's lectures that are saved or can be downloaded; one with no summary to download is left out.
export function downloadCourses(tree: LibraryCourse[], copies: PhoneCopies): PickCourse[] {
  return coursesOf(tree, (lecture) => {
    const state = savedState(lecture, copies)
    return state !== 'none' ? state : lecture.pdf ? 'open' : null
  })
}

// Everything the phone holds, all of it removable.
export const cleanCourses = (copies: PhoneCopies): PickCourse[] =>
  coursesOf(libraryCourses(copies), () => 'open')

export const canPick = (row: PickRow) => row.state !== 'saved'

export const picked = (rows: PickRow[], ticked: ReadonlySet<string>): LibraryLecture[] =>
  rows.filter((row) => canPick(row) && ticked.has(row.key)).map((row) => row.lecture)

// The checkbox over several rows; 'saved' when none of them can be picked.
export type GroupTick = 'all' | 'some' | 'none' | 'saved'

export function groupTick(rows: PickRow[], ticked: ReadonlySet<string>): GroupTick {
  const open = rows.filter(canPick)
  if (!open.length) return 'saved'
  const on = open.filter((row) => ticked.has(row.key)).length
  return on === 0 ? 'none' : on === open.length ? 'all' : 'some'
}
