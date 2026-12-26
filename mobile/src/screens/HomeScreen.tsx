import { Trans } from '@lingui/react/macro'
import type { Connection } from '@/services/connection'
import { currentOf, useMarks, type DoneMarks } from '@/services/done'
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
  marks,
  onOpen,
}: { course: LibraryCourse } & Pick<Props, 'marks' | 'onOpen'>) {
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
    <section className="course current">
      <h2 className="current__course">{course.name}</h2>
      {course.lectures.length === 0 && course.recitations.length === 0 && (
        <p className="screen__hint">
          <Trans>No lectures yet</Trans>
        </p>
      )}
      {row(course.lectures, <Trans>All lectures done</Trans>)}
      {row(course.recitations, <Trans>All recitations done</Trans>)}
    </section>
  )
}

// Where the user is in each course, one tap from its summary.
export default function HomeScreen({ connection, marks, onOpen }: Props) {
  const { tree, reload } = useTree(connection, marks)
  // Never waited for, as on Lectures.
  const copies = usePhoneCopies()

  if (tree === null || tree === 'failed') {
    return <TreeWait failed={tree === 'failed'} onRetry={() => void reload()} />
  }
  return (
    <section className="screen">
      {tree.length === 0 && (
        <p className="screen__lead">
          <Trans>No courses on the computer yet</Trans>
        </p>
      )}
      {(copies ? withSavedCopies(tree, copies) : tree).map((course) => (
        <CourseCard key={course.name} course={course} marks={marks} onOpen={onOpen} />
      ))}
    </section>
  )
}
