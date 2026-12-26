import { useLayoutEffect, useRef } from 'react'
import { Trans } from '@lingui/react/macro'
import type { Connection } from '@/services/connection'
import { currentOf, useMarks, type DoneMarks } from '@/services/done'
import { courseFirst, lastOpenedCourse } from '@/services/lastOpened'
import type { LibraryCourse, LibraryLecture } from '@/services/library'
import { withSavedCopies } from '@/services/offline'
import CourseScreen from './CourseScreen'
import LectureButton from './LectureButton'
import { CheckIcon, ForwardIcon } from './icons'
import { useKeptScroll } from './useKeptScroll'
import { usePhoneCopies } from './usePhoneCopies'
import { TreeWait, useTree } from './useTree'

interface Props {
  connection: Connection
  marks: DoneMarks
  // The course whose page is open over Home; null while none is.
  listed: string | null
  onList(course: string | null): void
  // Another screen shows in place of that page, and gives it back as it was left.
  covered: boolean
  onOpen(lecture: LibraryLecture): void
}

// One course: its current lecture and its current recitation, or a line that says all are done, and the
// way to its page.
function CourseCard({
  course,
  open,
  marks,
  onOpen,
  onList,
}: {
  course: LibraryCourse
  open: boolean
  marks: DoneMarks
  onOpen(lecture: LibraryLecture): void
  onList(): void
}) {
  const state = useMarks(marks)
  const row = (lectures: LibraryLecture[], allDone: JSX.Element) => {
    if (lectures.length === 0) return null
    const current = currentOf(state, lectures)
    return current ? (
      <LectureButton lecture={current} onOpen={() => onOpen(current)}>
        <ForwardIcon />
      </LectureButton>
    ) : (
      <p className="current__done">
        <CheckIcon />
        {allDone}
      </p>
    )
  }
  return (
    <details className="course current" open={open}>
      <summary className="course__name">
        <span className="course__title">{course.name}</span>
      </summary>
      {course.lectures.length === 0 && course.recitations.length === 0 ? (
        <p className="screen__hint">
          <Trans>No lectures yet</Trans>
        </p>
      ) : (
        <>
          {row(course.lectures, <Trans>All lectures done</Trans>)}
          {row(course.recitations, <Trans>All recitations done</Trans>)}
          <button type="button" className="lecture current__all" onClick={onList}>
            <Trans>All lectures</Trans>
            <ForwardIcon />
          </button>
        </>
      )}
    </details>
  )
}

// Where the user is in each course: the last opened course first and open, the others a tap away. A
// course's page shows over it, and leaves it as it was.
export default function HomeScreen({ connection, marks, listed, onList, covered, onOpen }: Props) {
  const { tree, reload } = useTree(connection, marks)
  // Never waited for: the tree shows as it is until the phone's copies are read.
  const copies = usePhoneCopies()
  // The top card, settled by the first tree Home shows, so a later one never moves or closes it.
  const first = useRef<string | null>(null)
  useKeptScroll(covered || listed !== null)

  const loaded = Array.isArray(tree)
  const listable = (course: LibraryCourse) =>
    course.name === listed && (course.lectures.length > 0 || course.recitations.length > 0)
  // The computer has nothing left to list there; a summary read over the page keeps both until it closes.
  const gone = loaded && !covered && listed !== null && !tree.some(listable)
  // Before the other effects, so the page's history entry goes in one step with that summary's.
  useLayoutEffect(() => {
    if (gone) onList(null)
  }, [gone, onList])

  if (!loaded) {
    return covered ? null : <TreeWait failed={tree === 'failed'} onRetry={() => void reload()} />
  }
  const courses = copies ? withSavedCopies(tree, copies) : tree
  first.current ??= courseFirst(courses, lastOpenedCourse())[0]?.name ?? null
  const page = courses.find((course) => course.name === listed)
  return (
    <>
      <section className="screen" hidden={covered || listed !== null}>
        {courses.length === 0 && (
          <p className="screen__lead">
            <Trans>No courses on the computer yet</Trans>
          </p>
        )}
        {courseFirst(courses, first.current).map((course) => (
          <CourseCard
            key={course.name}
            course={course}
            open={course.name === first.current}
            marks={marks}
            onOpen={onOpen}
            onList={() => onList(course.name)}
          />
        ))}
      </section>
      {page && (
        <CourseScreen
          course={page}
          connection={connection}
          marks={marks}
          covered={covered}
          onOpen={onOpen}
          onBack={() => onList(null)}
        />
      )}
    </>
  )
}
