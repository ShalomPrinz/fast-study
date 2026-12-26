import { Trans } from '@lingui/react/macro'
import type { Connection } from '@/services/connection'
import type { DoneMarks } from '@/services/done'
import type { LibraryCourse, LibraryLecture } from '@/services/library'
import LectureRows, { DoneCount } from './LectureRows'
import { useKeptScroll } from './useKeptScroll'

interface Props {
  course: LibraryCourse
  connection: Connection
  marks: DoneMarks
  // Another screen shows in its place, and gives it back as it was left.
  covered: boolean
  onOpen(lecture: LibraryLecture): void
  onBack(): void
}

// Every lecture and recitation of one course, opened from its Home card.
export default function CourseScreen({
  course,
  connection,
  marks,
  covered,
  onOpen,
  onBack,
}: Props) {
  useKeptScroll(covered)
  return (
    <section className="screen screen--course" hidden={covered}>
      <div className="summary-head">
        <button type="button" className="button button--back" onClick={onBack}>
          <Trans>Back</Trans>
        </button>
        <h2 className="screen__title summary-head__name">{course.name}</h2>
        <DoneCount marks={marks} lectures={course.lectures} />
      </div>
      <div className="course">
        <LectureRows
          course={course}
          connection={connection}
          marks={marks}
          counted
          onOpen={onOpen}
        />
      </div>
    </section>
  )
}
