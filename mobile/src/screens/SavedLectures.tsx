import { Trans } from '@lingui/react/macro'
import type { Connection } from '@/services/connection'
import type { DoneMarks } from '@/services/done'
import { groupByCourse, type LibraryLecture } from '@/services/library'
import { lecturesOfKeys } from '@/services/pdfCache'
import CleanButton from './CleanButton'
import CourseList from './CourseList'
import { usePhoneCopies } from './usePhoneCopies'

interface Props {
  connection: Connection
  marks: DoneMarks
  onOpen(lecture: LibraryLecture): void
  onClean(): void
}

// The summaries the phone can open without the desktop; nothing when none are saved.
export default function SavedLectures({ connection, marks, onOpen, onClean }: Props) {
  const copies = usePhoneCopies()
  if (!copies?.pdfKeys.size) return null
  return (
    <section className="screen screen--saved">
      <div className="pick-head">
        <h2 className="screen__title">
          <Trans>Saved on this phone</Trans>
        </h2>
        <CleanButton onClick={onClean} />
      </div>
      <CourseList
        courses={groupByCourse(lecturesOfKeys([...copies.pdfKeys]))}
        connection={connection}
        marks={marks}
        onOpen={onOpen}
      />
    </section>
  )
}
