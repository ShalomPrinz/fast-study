import { useCourseTreeContext } from '@/shared/contexts/CourseTreeContext'
import { jobsForRef, useJobsByRef } from '@/shared/contexts/DownloadJobsContext'
import type { Item } from '@/services/autoDownloader'
import {
  resolveRow,
  useRowEdits,
  useRowLocksMap,
} from '@/features/downloads/session/RowEditsContext'
import { useAllExpansions } from '@/features/downloads/session/RowExpansionsContext'
import { useEngagedRefs } from '@/features/downloads/bulk/SectionRunsContext'
import { hasResource } from '@/features/downloads/existingItems'
import { buildNewView, recognisedByRef } from './recordingGroups'

// The New list's groups and the predicates that built them. Pure reads of context, so the filter row
// can count them while `NewView` renders them, each from the same state.
export function useNewList(course: string, items: Item[]) {
  const { courses } = useCourseTreeContext()
  const edits = useRowEdits()
  const locks = useRowLocksMap()
  const expansions = useAllExpansions()
  const jobsByRef = useJobsByRef()
  const heldByRun = useEngagedRefs(course)

  const skipped = courses.find((c) => c.name === course)?.skipped ?? []
  const childrenOf = (ref: string) => {
    const state = expansions[ref]
    return state?.expanded ? state.children : null
  }
  // Fetched children, even once collapsed: a playlist counts as 1 only while never fetched.
  const fetchedOf = (ref: string) => expansions[ref]?.children ?? null

  // Downloaded by stored source, or by the suggested name — never the typed one, so a row does not
  // vanish while the user retypes its name onto an existing lecture.
  const isDone = (item: Item) => {
    const { name, kind } = resolveRow(
      item,
      { kind: edits[item.ref]?.kind },
      courses,
      course,
      locks[item.ref],
    )
    return recognisedByRef(item, courses, course) || hasResource(item, name, kind, courses, course)
  }

  // A run walking the row or a download running on it keeps it listed until it lands.
  const byRef = new Map<string, Item>()
  for (const item of items) {
    byRef.set(item.ref, item)
    for (const child of expansions[item.ref]?.children ?? []) byRef.set(child.ref, child)
  }
  const engaged = (ref: string) => {
    const item = byRef.get(ref)
    const working =
      heldByRun.has(ref) || jobsForRef(jobsByRef, course, ref).some((j) => j.status === 'running')
    return working && !(item && isDone(item))
  }

  const groups = buildNewView(items, {
    skipped: new Set(skipped),
    isDone,
    engaged,
    childrenOf,
    fetchedOf,
  })
  return { groups, engaged, isDone, byRef, skipped }
}
