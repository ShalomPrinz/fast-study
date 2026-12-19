import { useCallback, useEffect, useRef, useState } from 'react'
import { Trans } from '@lingui/react/macro'
import type { Course } from '@/types'
import { touches, type Connection } from '@/services/connection'
import { libraryOf, TREE_PATH, type LibraryCourse, type LibraryLecture } from '@/services/library'

interface Props {
  connection: Connection
  onOpen(lecture: LibraryLecture): void
}

// Null while loading, 'failed' when the tree could not be read.
type Tree = LibraryCourse[] | null | 'failed'

function LectureRow({ lecture, onOpen }: { lecture: LibraryLecture; onOpen(): void }) {
  return (
    <li>
      <button type="button" className="lecture" disabled={!lecture.pdf} onClick={onOpen}>
        <span className="lecture__name">{lecture.name}</span>
        {!lecture.pdf && (
          <span className="lecture__meta">
            {lecture.hasSummary ? <Trans>No PDF yet</Trans> : <Trans>No summary yet</Trans>}
          </span>
        )}
      </button>
    </li>
  )
}

function CourseSection({
  course,
  onOpen,
}: {
  course: LibraryCourse
  onOpen(lecture: LibraryLecture): void
}) {
  const rows = (items: LibraryLecture[]) => (
    <ul className="lectures">
      {items.map((lecture) => (
        <LectureRow
          key={`${lecture.kind}|${lecture.name}`}
          lecture={lecture}
          onOpen={() => onOpen(lecture)}
        />
      ))}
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
        tree.map((course) => <CourseSection key={course.name} course={course} onOpen={onOpen} />)
      )}
    </section>
  )
}
