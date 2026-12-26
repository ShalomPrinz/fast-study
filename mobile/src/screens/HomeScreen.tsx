import { useRef } from 'react'
import { Trans } from '@lingui/react/macro'
import type { Connection } from '@/services/connection'
import { currentOf, useMarks, type DoneMarks } from '@/services/done'
import { courseFirst, lastOpenedCourse } from '@/services/lastOpened'
import type { LibraryCourse, LibraryLecture } from '@/services/library'
import { withSavedCopies } from '@/services/offline'
import LectureButton from './LectureButton'
import { CheckIcon, ForwardIcon } from './icons'
import { usePhoneCopies } from './usePhoneCopies'
import { TreeWait, useTree } from './useTree'

interface Props {
  connection: Connection
  marks: DoneMarks
  onOpen(lecture: LibraryLecture): void
}

// One course: its current lecture and its current recitation, or a line that says all are done.
function CourseCard({
  course,
  open,
  marks,
  onOpen,
}: { course: LibraryCourse; open: boolean } & Pick<Props, 'marks' | 'onOpen'>) {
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
      <summary className="course__name">{course.name}</summary>
      {course.lectures.length === 0 && course.recitations.length === 0 && (
        <p className="screen__hint">
          <Trans>No lectures yet</Trans>
        </p>
      )}
      {row(course.lectures, <Trans>All lectures done</Trans>)}
      {row(course.recitations, <Trans>All recitations done</Trans>)}
    </details>
  )
}

// Where the user is in each course: the last opened course first and open, the others a tap away.
export default function HomeScreen({ connection, marks, onOpen }: Props) {
  const { tree, reload } = useTree(connection, marks)
  // Never waited for, as on Lectures.
  const copies = usePhoneCopies()
  // The top card, settled by the first tree Home shows, so a later one never moves or closes it.
  const first = useRef<string | null>(null)

  if (tree === null || tree === 'failed') {
    return <TreeWait failed={tree === 'failed'} onRetry={() => void reload()} />
  }
  const courses = copies ? withSavedCopies(tree, copies) : tree
  first.current ??= courseFirst(courses, lastOpenedCourse())[0]?.name ?? null
  return (
    <section className="screen">
      {tree.length === 0 && (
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
        />
      ))}
    </section>
  )
}
