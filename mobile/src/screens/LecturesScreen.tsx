import { useCallback, useEffect, useRef, useState } from 'react'
import { Trans } from '@lingui/react/macro'
import type { Course } from '@/types'
import { touches, type Connection } from '@/services/connection'
import { libraryOf, TREE_PATH, type LibraryCourse, type LibraryLecture } from '@/services/library'
import CourseList from './CourseList'

interface Props {
  connection: Connection
  onOpen(lecture: LibraryLecture): void
}

// Null while loading, 'failed' when the tree could not be read.
type Tree = LibraryCourse[] | null | 'failed'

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
        <CourseList courses={tree} connection={connection} onOpen={onOpen} />
      )}
    </section>
  )
}
