import { useCallback, useEffect, useRef, useState } from 'react'
import { Trans } from '@lingui/react/macro'
import type { Course } from '@/types'
import { touches, type Connection } from '@/services/connection'
import { libraryOf, TREE_PATH, type LibraryCourse } from '@/services/library'

// Null while loading, 'failed' when the tree could not be read.
export type Tree = LibraryCourse[] | null | 'failed'

// The desktop's course tree, re-read when it says the tree changed.
export function useTree(connection: Connection) {
  const [tree, setTree] = useState<Tree>(null)
  // Only the newest read lands, so an older answer arriving late cannot replace it.
  const latest = useRef(0)

  const reload = useCallback(async () => {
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
