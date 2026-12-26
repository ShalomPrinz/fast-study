import { useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { Connection } from '@/services/connection'
import { isDone, useMarks, type DoneMarks } from '@/services/done'
import type { LibraryCourse, LibraryLecture } from '@/services/library'
import { openSummary } from '@/services/offline'
import { openPdfElsewhere, type OpenOutcome } from '@/services/openPdf'
import DoneToggle, { DoneMark } from './DoneToggle'
import OpenIcon from './OpenIcon'
import OpenNotice from './OpenNotice'

interface Props {
  courses: LibraryCourse[]
  connection: Connection
  marks: DoneMarks
  // Course titles count their done lectures; only where every lecture is listed.
  counted?: boolean
  onOpen(lecture: LibraryLecture): void
}

// What the row's "Open in another app" last did; `key` names the row.
type Opening = { key: string; outcome: OpenOutcome | 'busy' } | null

interface RowActions {
  marks: DoneMarks
  opening: Opening
  onOpen(lecture: LibraryLecture): void
  onOpenElsewhere(lecture: LibraryLecture, key: string): void
}

const rowKey = (course: LibraryCourse, lecture: LibraryLecture) =>
  `${course.name}|${lecture.kind}|${lecture.name}`

// How many of these are done, once one is.
function DoneCount({ marks, lectures }: { marks: DoneMarks; lectures: LibraryLecture[] }) {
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
        <button
          type="button"
          className="lecture"
          disabled={!lecture.pdf}
          title={lecture.pdf ? undefined : lecture.hasSummary ? t`No PDF yet` : t`No summary yet`}
          onClick={onOpen}
        >
          <span className="lecture__name">{lecture.name}</span>
          {!lecture.pdf && (
            <span className="lecture__meta">
              {lecture.hasSummary ? <Trans>No PDF yet</Trans> : <Trans>No summary yet</Trans>}
            </span>
          )}
        </button>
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

function CourseSection({
  course,
  marks,
  counted,
  opening,
  onOpen,
  onOpenElsewhere,
}: RowActions & {
  course: LibraryCourse
  counted: boolean
}) {
  const rows = (items: LibraryLecture[]) => (
    <ul className="lectures">
      {items.map((lecture) => {
        const key = rowKey(course, lecture)
        return (
          <LectureRow
            key={key}
            lecture={lecture}
            marks={marks}
            opening={opening?.key === key ? opening.outcome : null}
            onOpen={() => onOpen(lecture)}
            onOpenElsewhere={() => onOpenElsewhere(lecture, key)}
          />
        )
      })}
    </ul>
  )
  return (
    <details className="course">
      <summary className="course__name">
        <span className="course__title">
          {course.name}
          {counted && <DoneCount marks={marks} lectures={course.lectures} />}
        </span>
      </summary>
      {course.lectures.length === 0 && course.recitations.length === 0 && (
        <p className="screen__hint">
          <Trans>No lectures yet</Trans>
        </p>
      )}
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
    </details>
  )
}

// Courses with their lecture rows: the desktop's tree, or what the phone saved while it is offline.
export default function CourseList({ courses, connection, marks, counted = false, onOpen }: Props) {
  const [opening, setOpening] = useState<Opening>(null)

  const openElsewhere = async (lecture: LibraryLecture, key: string) => {
    const { pdf } = lecture
    if (!pdf) return setOpening({ key, outcome: 'failed' })
    setOpening({ key, outcome: 'busy' })
    const outcome = await openPdfElsewhere(
      () => openSummary(connection.gateway(), { ...lecture, pdf }),
      lecture.name,
    )
    setOpening((now) => (now?.key === key ? { key, outcome } : now))
  }

  return courses.map((course) => (
    <CourseSection
      key={course.name}
      course={course}
      marks={marks}
      counted={counted}
      opening={opening}
      onOpen={onOpen}
      onOpenElsewhere={(lecture, key) => void openElsewhere(lecture, key)}
    />
  ))
}
