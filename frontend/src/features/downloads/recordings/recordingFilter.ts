import type { Item, Media } from '@/services/autoDownloader'
import type { Scope } from '@/features/downloads/source/scope'
import { entryCount, MEDIA_ORDER } from './recordingGroups'
import type { NewEntry, NewGroup } from './recordingGroups'

// Items per media in the scope: New counts the rows to approve, All every discovered item.
export function mediaCounts(
  scope: Scope,
  items: readonly Item[],
  newGroups: readonly NewGroup[],
): Record<Media, number> {
  const counts: Record<Media, number> = {
    video: 0,
    audio: 0,
    material: 0,
    assignment: 0,
    unknown: 0,
  }
  if (scope === 'all') {
    for (const item of items) counts[item.media]++
  } else {
    for (const g of newGroups)
      counts[g.media] = g.sections.reduce((n, s) => n + entryCount(s.entries), 0)
  }
  return counts
}

// The chips a scope offers: a media with nothing in it hides.
export function chipMedias(counts: Record<Media, number>): Media[] {
  return MEDIA_ORDER.filter((m) => counts[m] > 0)
}

// The media actually listed: chosen and non-empty, in display order.
export function shownMedias(selected: ReadonlySet<Media>, counts: Record<Media, number>): Media[] {
  return chipMedias(counts).filter((m) => selected.has(m))
}

export function toggleMedia(selected: ReadonlySet<Media>, media: Media): Set<Media> {
  const next = new Set(selected)
  if (!next.delete(media)) next.add(media)
  return next
}

// Case-insensitive contains on the title; a blank query matches everything.
export function titleMatches(title: string, query: string): boolean {
  const q = query.trim().toLowerCase()
  return !q || title.toLowerCase().includes(q)
}

export function filterItems(items: readonly Item[], query: string): Item[] {
  return items.filter((i) => titleMatches(i.title, query))
}

// A playlist header travels with the children that follow it: it stays when it or any of them matches,
// and a matching header keeps all its children.
function filterEntries(entries: readonly NewEntry[], query: string): NewEntry[] {
  const out: NewEntry[] = []
  let block: NewEntry[] = []
  const flush = () => {
    const [head, ...rest] = block
    if (head?.playlist) {
      const kept = titleMatches(head.item.title, query)
        ? rest
        : rest.filter((e) => titleMatches(e.item.title, query))
      if (titleMatches(head.item.title, query) || kept.length) out.push(head, ...kept)
    } else out.push(...block.filter((e) => titleMatches(e.item.title, query)))
    block = []
  }
  for (const e of entries) {
    if (e.playlist) flush()
    block.push(e)
  }
  flush()
  return out
}

// The New groups the chips and name filter leave; a section or media with no entry left drops.
export function filterNewGroups(
  groups: readonly NewGroup[],
  selected: ReadonlySet<Media>,
  query: string,
): NewGroup[] {
  return groups
    .filter((g) => selected.has(g.media))
    .map((g) => ({
      ...g,
      sections: g.sections
        .map((s) => ({ ...s, entries: filterEntries(s.entries, query) }))
        .filter((s) => s.entries.length > 0),
    }))
    .filter((g) => g.sections.length > 0)
}

// What a queue holds per media, in display order, zero parts omitted.
export function queueBreakdown(queue: readonly { media: Media }[]): [Media, number][] {
  return MEDIA_ORDER.map((m): [Media, number] => [
    m,
    queue.filter((i) => i.media === m).length,
  ]).filter(([, n]) => n > 0)
}
