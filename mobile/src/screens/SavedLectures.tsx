import { Trans } from '@lingui/react/macro'
import type { DoneMarks } from '@/services/done'
import type { Spot } from '@/services/bookmarks'
import { groupByCourse, type LibraryLecture } from '@/services/library'
import { lecturesOfKeys } from '@/services/pdfCache'
import BookmarkRow from './BookmarkRow'
import CleanButton from './CleanButton'
import LectureRows from './LectureRows'
import { usePhoneCopies } from './usePhoneCopies'

interface Props {
  marks: DoneMarks
  onOpen(lecture: LibraryLecture, at?: Spot): void
  onClean(): void
}

// The summaries the phone can open without the desktop, under the newest bookmarks; nothing when none are saved.
export default function SavedLectures({ marks, onOpen, onClean }: Props) {
  const copies = usePhoneCopies()
  if (!copies?.pdfKeys.size) return null
  const courses = groupByCourse(lecturesOfKeys([...copies.pdfKeys]))
  return (
    <section className="screen screen--saved">
      <div className="pick-head">
        <h2 className="screen__title">
          <Trans>Saved on this phone</Trans>
        </h2>
        <CleanButton onClick={onClean} />
      </div>
      <BookmarkRow
        lectures={courses.flatMap((course) => [...course.lectures, ...course.recitations])}
        onOpen={onOpen}
        latest
      />
      {courses.map((course) => (
        <details key={course.name} className="course">
          <summary className="course__name">
            <span className="course__title">{course.name}</span>
          </summary>
          <LectureRows course={course} marks={marks} onOpen={onOpen} />
        </details>
      ))}
    </section>
  )
}
