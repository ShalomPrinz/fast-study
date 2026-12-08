export const PAGE_SIZE = 20

export interface SearchMemory {
  query: string
  wholeWord: boolean
  includeLectures: boolean
  includeRecitations: boolean
  shown: number
  expanded: Set<string>
}

const fresh = (): SearchMemory => ({
  query: '',
  wholeWord: false,
  includeLectures: true,
  includeRecitations: true,
  shown: PAGE_SIZE,
  expanded: new Set(),
})

// Module-level on purpose: outlives the route's unmount, dies with the window. See docs/SEARCH.md.
let saved = fresh()

export const recallSearch = () => saved
export const rememberSearch = (state: SearchMemory) => {
  saved = state
}
export const forgetSearch = () => {
  saved = fresh()
}

// Applies a user change; one that alters what is searched drops the page and expanded cards, a
// paging change (shown / expanded) keeps them. Only user actions call this, never a mount or load.
export function applySearchChange(prev: SearchMemory, patch: Partial<SearchMemory>): SearchMemory {
  const next = { ...prev, ...patch }
  const searchChanged =
    next.query !== prev.query ||
    next.wholeWord !== prev.wholeWord ||
    next.includeLectures !== prev.includeLectures ||
    next.includeRecitations !== prev.includeRecitations
  return searchChanged ? { ...next, shown: PAGE_SIZE, expanded: new Set() } : next
}
