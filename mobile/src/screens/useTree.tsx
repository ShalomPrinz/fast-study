import { useCallback, useEffect, useRef, useState } from 'react'
import { Trans } from '@lingui/react/macro'
import type { Course } from '@/types'
import { touches, type Connection } from '@/services/connection'
import type { DoneMarks } from '@/services/done'
import { libraryOf, TREE_PATH, type LibraryCourse } from '@/services/library'

// Null while loading, 'failed' when the tree could not be read.
export type Tree = LibraryCourse[] | null | 'failed'

// The desktop's course tree, re-read when it says the tree changed; `marks` takes each read's done lectures.
export function useTree(connection: Connection, marks: DoneMarks) {
  const [tree, setTree] = useState<Tree>(null)
  // Only the newest read lands, so an older answer arriving late cannot replace it.
  const latest = useRef(0)

  const reload = useCallback(async () => {
    const gateway = connection.gateway()
    if (!gateway) return
    const id = ++latest.current
    const takeMarks = marks.reading()
    try {
      const next = await gateway.get<Course[]>(TREE_PATH)
      if (id !== latest.current) return
      takeMarks(next)
      setTree(libraryOf(next))
    } catch {
      if (id === latest.current) setTree((prev) => (Array.isArray(prev) ? prev : 'failed'))
    }
  }, [connection, marks])

  useEffect(() => {
    void reload()
    return connection.onNotify((data) => {
      if (touches(data, 'tree')) void reload()
    })
  }, [connection, reload])

  return { tree, reload }
}

// What a screen shows until it has the tree.
export function TreeWait({ failed, onRetry }: { failed: boolean; onRetry(): void }) {
  if (!failed) {
    return (
      <p className="screen__lead">
        <Trans>Loading lectures…</Trans>
      </p>
    )
  }
  return (
    <section className="screen">
      <p className="screen__lead">
        <Trans>Lectures unavailable right now</Trans>
      </p>
      <button type="button" className="button" onClick={onRetry}>
        <Trans>Try again</Trans>
      </button>
    </section>
  )
}
