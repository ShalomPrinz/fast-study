import { useEffect, useState } from 'react'
import { Trans } from '@lingui/react/macro'
import type { Connection } from '@/services/connection'
import { groupByCourse, type LibraryCourse, type LibraryLecture } from '@/services/library'
import { savedLectures } from '@/services/pdfCache'
import CourseList from './CourseList'

interface Props {
  connection: Connection
  onOpen(lecture: LibraryLecture): void
}

// The summaries the phone can open without the desktop; nothing when none are saved.
export default function SavedLectures({ connection, onOpen }: Props) {
  const [saved, setSaved] = useState<LibraryCourse[]>([])

  useEffect(() => {
    let live = true
    void savedLectures().then((lectures) => live && setSaved(groupByCourse(lectures)))
    return () => {
      live = false
    }
  }, [])

  if (saved.length === 0) return null
  return (
    <section className="screen screen--saved">
      <h2 className="screen__title">
        <Trans>Saved on this phone</Trans>
      </h2>
      <CourseList courses={saved} connection={connection} onOpen={onOpen} />
    </section>
  )
}
