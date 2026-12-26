import { useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { Connection } from '@/services/connection'
import { isDone, useMarks, type DoneMarks } from '@/services/done'
import type { LibraryCourse, LibraryLecture } from '@/services/library'
import { openSummary } from '@/services/offline'
import { openPdfElsewhere, type OpenOutcome } from '@/services/openPdf'
import DoneToggle, { DoneMark } from './DoneToggle'
import LectureButton from './LectureButton'
import OpenIcon from './OpenIcon'
import OpenNotice from './OpenNotice'

interface Props {
  course: LibraryCourse
  connection: Connection
  marks: DoneMarks
  // The recitations' heading counts the done ones; only where every one is listed.
  counted?: boolean
  onOpen(lecture: LibraryLecture): void
}

// What the row's "Open in another app" last did; `key` names the row.
type Opening = { key: string; outcome: OpenOutcome | 'busy' } | null

const rowKey = (lecture: LibraryLecture) => `${lecture.kind}|${lecture.name}`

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
  opening,
  onOpen,
  onOpenElsewhere,
}: {
  lecture: LibraryLecture
  marks: DoneMarks
  opening: OpenOutcome | 'busy' | null
  onOpen(): void
  onOpenElsewhere(): void
}) {
  const { t } = useLingui()
  const done = isDone(useMarks(marks), lecture)
  return (
    <li>
      <div className={`lecture-row ${done ? 'lecture-row--done' : ''}`}>
        <DoneToggle marks={marks} lecture={lecture} />
        <LectureButton lecture={lecture} onOpen={onOpen} />
        {lecture.pdf && (
          <button
            type="button"
            className="lecture__open"
            aria-label={t`Open in another app`}
            disabled={opening === 'busy'}
            title={opening === 'busy' ? t`Preparing the summary…` : undefined}
            onClick={onOpenElsewhere}
          >
            <OpenIcon />
          </button>
        )}
      </div>
      <OpenNotice outcome={opening} />
    </li>
  )
}

// A course's lectures, then its recitations: the desktop's, or what the phone saved while it is offline.
export default function LectureRows({ course, connection, marks, counted = false, onOpen }: Props) {
  const [opening, setOpening] = useState<Opening>(null)

  const openElsewhere = async (lecture: LibraryLecture) => {
    const key = rowKey(lecture)
    const { pdf } = lecture
    if (!pdf) return setOpening({ key, outcome: 'failed' })
    setOpening({ key, outcome: 'busy' })
    const outcome = await openPdfElsewhere(
      () => openSummary(connection.gateway(), { ...lecture, pdf }),
      lecture.name,
    )
    setOpening((now) => (now?.key === key ? { key, outcome } : now))
  }

  const rows = (items: LibraryLecture[]) => (
    <ul className="lectures">
      {items.map((lecture) => {
        const key = rowKey(lecture)
        return (
          <LectureRow
            key={key}
            lecture={lecture}
            marks={marks}
            opening={opening?.key === key ? opening.outcome : null}
            onOpen={() => onOpen(lecture)}
            onOpenElsewhere={() => void openElsewhere(lecture)}
          />
        )
      })}
    </ul>
  )
  return (
    <>
      {course.lectures.length > 0 && rows(course.lectures)}
      {course.recitations.length > 0 && (
        <>
          <h3 className="course__group">
            <Trans>Recitations</Trans>
            {counted && <DoneCount marks={marks} lectures={course.recitations} />}
          </h3>
          {rows(course.recitations)}
        </>
      )}
    </>
  )
}
