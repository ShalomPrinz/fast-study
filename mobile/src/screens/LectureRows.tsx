import { Trans, useLingui } from '@lingui/react/macro'
import { isDone, useMarks, type DoneMarks } from '@/services/done'
import type { Spot } from '@/services/bookmarks'
import type { LibraryCourse, LibraryLecture } from '@/services/library'
import BookmarkRow from './BookmarkRow'
import DoneToggle, { DoneMark } from './DoneToggle'
import LectureButton from './LectureButton'

interface Props {
  course: LibraryCourse
  marks: DoneMarks
  // The recitations' heading counts the done ones; only where every one is listed.
  counted?: boolean
  onOpen(lecture: LibraryLecture, at?: Spot): void
}

// How many of these are done, once one is.
export function DoneCount({ marks, lectures }: { marks: DoneMarks; lectures: LibraryLecture[] }) {
  const { t } = useLingui()
  const state = useMarks(marks)
  const total = lectures.length
  const done = lectures.filter((lecture) => isDone(state, lecture)).length
  if (!done) return null
  return (
    <span className="done-count" role="img" aria-label={t`${done} of ${total} done`}>
      <DoneMark done />
      <bdi dir="ltr">
        {done}/{total}
      </bdi>
    </span>
  )
}

function LectureRow({
  lecture,
  marks,
  onOpen,
}: {
  lecture: LibraryLecture
  marks: DoneMarks
  onOpen(): void
}) {
  const done = isDone(useMarks(marks), lecture)
  return (
    <li>
      <div className={`lecture-row ${done ? 'lecture-row--done' : ''}`}>
        <DoneToggle marks={marks} lecture={lecture} />
        <LectureButton lecture={lecture} onOpen={onOpen} />
      </div>
    </li>
  )
}

// A course's lectures, then its recitations, each under its bookmarks: the desktop's, or what the phone saved
// while it is offline.
export default function LectureRows({ course, marks, counted = false, onOpen }: Props) {
  const rows = (items: LibraryLecture[]) => (
    <ul className="lectures">
      {items.map((lecture) => (
        <LectureRow
          key={`${lecture.kind}|${lecture.name}`}
          lecture={lecture}
          marks={marks}
          onOpen={() => onOpen(lecture)}
        />
      ))}
    </ul>
  )
  return (
    <>
      <BookmarkRow lectures={course.lectures} onOpen={onOpen} />
      {course.lectures.length > 0 && rows(course.lectures)}
      {course.recitations.length > 0 && (
        <>
          <h3 className="course__group">
            <Trans>Recitations</Trans>
            {counted && <DoneCount marks={marks} lectures={course.recitations} />}
          </h3>
          <BookmarkRow lectures={course.recitations} onOpen={onOpen} />
          {rows(course.recitations)}
        </>
      )}
    </>
  )
}
