import { useCallback, useEffect, useRef, useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { Course } from '@/types'
import { touches, type Connection } from '@/services/connection'
import { libraryOf, TREE_PATH, type LibraryCourse, type LibraryLecture } from '@/services/library'
import { openPdfElsewhere, type OpenOutcome } from '@/services/openPdf'
import { summaryPdf } from '@/services/pdfCache'
import OpenIcon from './OpenIcon'
import OpenNotice from './OpenNotice'

interface Props {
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

// Null while loading, 'failed' when the tree could not be read.
type Tree = LibraryCourse[] | null | 'failed'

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
        <button type="button" className="lecture" disabled={!lecture.pdf} onClick={onOpen}>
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

export default function LecturesScreen({ connection, onOpen }: Props) {
  const [tree, setTree] = useState<Tree>(null)
  const [opening, setOpening] = useState<Opening>(null)
  // Only the newest read lands, so an older answer arriving late cannot replace it.
  const latest = useRef(0)

  const load = useCallback(async () => {
    const gateway = connection.gateway()
    if (!gateway) return
    const id = ++latest.current
    try {
      const next = libraryOf(await gateway.get<Course[]>(TREE_PATH))
      if (id === latest.current) setTree(next)
    } catch {
      if (id === latest.current) setTree((prev) => (Array.isArray(prev) ? prev : 'failed'))
    }
  }, [connection])

  useEffect(() => {
    void load()
    return connection.onNotify((data) => {
      if (touches(data, 'tree')) void load()
    })
  }, [connection, load])

  const openElsewhere = async (lecture: LibraryLecture, key: string) => {
    const gateway = connection.gateway()
    const { pdf } = lecture
    if (!gateway || !pdf) return setOpening({ key, outcome: 'failed' })
    setOpening({ key, outcome: 'busy' })
    const outcome = await openPdfElsewhere(
      () => summaryPdf(gateway, { ...lecture, pdf }),
      lecture.name,
    )
    setOpening((now) => (now?.key === key ? { key, outcome } : now))
  }

  if (tree === null) {
    return (
      <p className="screen__lead">
        <Trans>Loading lectures…</Trans>
      </p>
    )
  }
  if (tree === 'failed') {
    return (
      <section className="screen">
        <p className="screen__lead">
          <Trans>Lectures unavailable right now</Trans>
        </p>
        <button type="button" className="button" onClick={() => void load()}>
          <Trans>Try again</Trans>
        </button>
      </section>
    )
  }
  return (
    <section className="screen">
      {tree.length === 0 ? (
        <p className="screen__lead">
          <Trans>No courses on the computer yet</Trans>
        </p>
      ) : (
        tree.map((course) => (
          <CourseSection
            key={course.name}
            course={course}
            opening={opening}
            onOpen={onOpen}
            onOpenElsewhere={(lecture, key) => void openElsewhere(lecture, key)}
          />
        ))
      )}
    </section>
  )
}
