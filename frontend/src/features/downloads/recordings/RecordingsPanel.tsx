import { useState } from 'react'
import { createPortal } from 'react-dom'
import type { Item, Media } from '@/services/autoDownloader'
import ScopeControls from '@/features/downloads/source/ScopeControls'
import type { Scope } from '@/features/downloads/source/scope'
import { readMediaFilter, writeMediaFilter } from '@/features/downloads/source/scope'
import AllView from './AllView'
import NewView from './NewView'
import { chipMedias, mediaCounts, shownMedias, toggleMedia } from './recordingFilter'
import { useNewList } from './useNewList'

interface Props {
  course: string
  items: Item[]
  scope: Scope
  onScope: (scope: Scope) => void
  onReconnect: () => void
  // The user changed what is listed (scope, chips or name), in-list links included.
  onRefilter: () => void
  // The page's frozen strip above the scroller, which the filter row is portalled into.
  controlsHost: HTMLElement | null
}

// The loaded course: the New or All list, and its one filter row (scope, media chips, name). The row
// counts New through the same `useNewList` the New list renders from. Keyed per load by its parent.
export default function RecordingsPanel({
  course,
  items,
  scope,
  onScope,
  onReconnect,
  onRefilter,
  controlsHost,
}: Props) {
  const [media, setMedia] = useState(readMediaFilter)
  const [query, setQuery] = useState('')
  const { groups } = useNewList(course, items)

  function chooseMedia(next: Set<Media>) {
    setMedia(next)
    writeMediaFilter(next)
    onRefilter()
  }
  function chooseQuery(next: string) {
    setQuery(next)
    onRefilter()
  }
  function chooseScope(next: Scope) {
    onScope(next)
    onRefilter()
  }
  const newCounts = mediaCounts('new', items, groups)
  const counts = mediaCounts(scope, items, groups)
  const shown = shownMedias(media, counts)
  const sum = (c: Record<Media, number>) => Object.values(c).reduce((a, b) => a + b, 0)

  return (
    <>
      {controlsHost &&
        createPortal(
          <ScopeControls
            scope={scope}
            onScope={chooseScope}
            counts={{ new: sum(newCounts), all: items.length }}
            chips={chipMedias(counts).map((m) => ({
              media: m,
              count: counts[m],
              on: media.has(m),
            }))}
            onToggle={(m) => chooseMedia(toggleMedia(media, m))}
            query={query}
            onQuery={chooseQuery}
          />,
          controlsHost,
        )}
      {scope === 'new' ? (
        <NewView
          course={course}
          items={items}
          onReconnect={onReconnect}
          onShowAll={(m) => {
            chooseMedia(new Set(media).add(m))
            chooseQuery('')
            chooseScope('all')
          }}
          filter={{ media, query }}
        />
      ) : (
        <AllView
          course={course}
          items={items}
          shown={shown}
          query={query}
          onReconnect={onReconnect}
          onShowMedia={(m) => {
            chooseMedia(new Set(media).add(m))
            chooseQuery('')
          }}
          onShowNew={() => chooseScope('new')}
        />
      )}
    </>
  )
}
