import {
  libraryOf,
  groupByCourse,
  textPath,
  type LectureId,
  type LibraryCourse,
  type LibraryLecture,
} from '@/services/library'
import {
  preparedElsewhere,
  savedState,
  type PhoneCopies,
  type SavedState,
} from '@/services/offline'

// The Offline page's decisions, apart from its markup so they can be tested.

export interface PrepareRow {
  lecture: LibraryLecture
  // Its `textPath`, as `OfflineState.ticked` holds it.
  key: string
  state: SavedState
  // Prepared, but the computer no longer lists it.
  gone: boolean
}

export interface PrepareCourse {
  name: string
  lectures: PrepareRow[]
  recitations: PrepareRow[]
}

const natural = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true })

const unlisted = (lecture: LectureId): LibraryLecture => ({
  ...lecture,
  hasSummary: false,
  pdf: null,
  text: null,
  driveUrl: null,
})

export const rowsOf = (course: PrepareCourse) => [...course.lectures, ...course.recitations]

// The tree's courses with the phone's state, the lectures gone from the tree after each course's own,
// and a course of their own for those whose course is gone too.
export function prepareCourses(
  tree: ReturnType<typeof libraryOf>,
  copies: PhoneCopies,
): PrepareCourse[] {
  const listed = tree.flatMap((course) => [...course.lectures, ...course.recitations])
  const gone = groupByCourse(preparedElsewhere(listed, copies).map(unlisted))
  const row = (isGone: boolean) => (lecture: LibraryLecture) => ({
    lecture,
    key: textPath(lecture),
    state: isGone ? ('saved' as const) : savedState(lecture, copies),
    gone: isGone,
  })
  const rows = (own: LibraryCourse | undefined, lost: LibraryCourse | undefined) => ({
    name: (own ?? lost!).name,
    lectures: [...(own?.lectures.map(row(false)) ?? []), ...(lost?.lectures.map(row(true)) ?? [])],
    recitations: [
      ...(own?.recitations.map(row(false)) ?? []),
      ...(lost?.recitations.map(row(true)) ?? []),
    ],
  })
  const names = new Set(tree.map((course) => course.name))
  return [
    ...tree.map((course) =>
      rows(
        course,
        gone.find((lost) => lost.name === course.name),
      ),
    ),
    ...gone.filter((lost) => !names.has(lost.name)).map((lost) => rows(undefined, lost)),
  ].sort((a, b) => natural(a.name, b.name))
}

// A saved lecture stays tickable, for removal, with nothing to save on the computer.
export const tickable = ({ lecture, state, gone }: PrepareRow) =>
  gone || lecture.pdf !== null || state !== 'none'

export const selected = (row: PrepareRow, ticked: ReadonlySet<string>) =>
  tickable(row) && ticked.has(row.key)

// A course's checkbox, or the "All courses" one: 'disabled' with nothing to tick.
export type GroupTick = 'all' | 'some' | 'none' | 'disabled'

export function groupTick(rows: PrepareRow[], ticked: ReadonlySet<string>): GroupTick {
  const open = rows.filter(tickable)
  if (!open.length) return 'disabled'
  const on = open.filter((row) => ticked.has(row.key)).length
  return on === 0 ? 'none' : on === open.length ? 'all' : 'some'
}

export const savedCount = (rows: PrepareRow[]) => rows.filter((row) => row.state !== 'none').length

// What the buttons act on. `settled` are ticked ones already up to date, unticked before a save so no
// removal offer is left behind.
export function selection(rows: PrepareRow[], ticked: ReadonlySet<string>) {
  const chosen = rows.filter((row) => selected(row, ticked))
  const lectures = (of: PrepareRow[]) => of.map((row) => row.lecture)
  return {
    save: lectures(
      chosen.filter((row) => !row.gone && row.lecture.pdf !== null && row.state !== 'saved'),
    ),
    settled: lectures(chosen.filter((row) => row.state === 'saved')),
    remove: lectures(chosen.filter((row) => row.state !== 'none')),
  }
}
