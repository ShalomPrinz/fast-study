import { useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { Connection } from '@/services/connection'
import type { LibraryCourse, LibraryLecture } from '@/services/library'
import { openSummary } from '@/services/offline'
import { openPdfElsewhere, type OpenOutcome } from '@/services/openPdf'
import OpenIcon from './OpenIcon'
import OpenNotice from './OpenNotice'

interface Props {
  courses: LibraryCourse[]
  connection: Connection
  onOpen(lecture: LibraryLecture): void
}

// What the row's "Open in another app" last did; `key` names the row.
type Opening = { key: string; outcome: OpenOutcome | 'busy' } | null

interface RowActions {
  opening: Opening
  onOpen(lecture: LibraryLecture): void
  onOpenElsewhere(lecture: LibraryLecture, key: string): void
}

const rowKey = (course: LibraryCourse, lecture: LibraryLecture) =>
  `${course.name}|${lecture.kind}|${lecture.name}`

function LectureRow({
  lecture,
  opening,
  onOpen,
  onOpenElsewhere,
}: {
  lecture: LibraryLecture
  opening: OpenOutcome | 'busy' | null
  onOpen(): void
  onOpenElsewhere(): void
}) {
  const { t } = useLingui()
  return (
    <li>
      <div className="lecture-row">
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
  opening,
  onOpen,
  onOpenElsewhere,
}: RowActions & {
  course: LibraryCourse
}) {
  const rows = (items: LibraryLecture[]) => (
    <ul className="lectures">
      {items.map((lecture) => {
        const key = rowKey(course, lecture)
        return (
          <LectureRow
            key={key}
            lecture={lecture}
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
      <summary className="course__name">{course.name}</summary>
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
          </h3>
          {rows(course.recitations)}
        </>
      )}
    </details>
  )
}

// Courses with their lecture rows: the desktop's tree, or what the phone saved while it is offline.
export default function CourseList({ courses, connection, onOpen }: Props) {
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
      opening={opening}
      onOpen={onOpen}
      onOpenElsewhere={(lecture, key) => void openElsewhere(lecture, key)}
    />
  ))
}
