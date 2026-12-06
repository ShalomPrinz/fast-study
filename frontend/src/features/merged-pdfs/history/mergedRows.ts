import type { InFlightEntry, MergedPdf, RunError, RunnerStatus } from '@/types'
import { inFlightKey, parseInFlightKey } from '@/shared/utils/inFlightKey'

/** What a waiting merge is queued behind: another merge, or the running summary of the merge `title`. */
export type WaitingOn = { kind: 'merge' } | { kind: 'summary'; title: string }

/** Where a merged PDF's run stands: another run of the course holds the lock (`waiting`), it is `running`, or it `failed`. */
export type MergedRun =
  | { state: 'idle' }
  | { state: 'waiting'; on: WaitingOn }
  | { state: 'running'; startedAt: string; size: number | null }
  | { state: 'failed'; error: RunError }

/** One history row; `item` is null for a first creation, which has no stored entry yet and is known by its file name only. */
export interface MergedRow {
  name: string
  item: MergedPdf | null
  run: MergedRun
}

function runOf(
  status: RunnerStatus | null,
  course: string,
  name: string,
  titles: Map<string, string>,
): MergedRun {
  const key = inFlightKey(course, name, 'merged')
  // A running entry outranks the error of the attempt before it: the backend clears that error only once the run ends.
  const live = status?.inFlight.find((e) => inFlightKey(e.course, e.lecture, e.kind) === key)
  if (live) {
    if (!live.waiting)
      return { state: 'running', startedAt: live.startedAt, size: live.size ?? null }
    // The course lock is shared with merged summaries, so a running one is what this merge waits for.
    const summary = status?.inFlight.find(
      (e) => e.kind === 'merged_summary' && e.course === course && !e.waiting,
    )
    return {
      state: 'waiting',
      on: summary
        ? { kind: 'summary', title: titles.get(summary.lecture) ?? summary.lecture }
        : { kind: 'merge' },
    }
  }
  const error = status?.errors[key]
  return error ? { state: 'failed', error } : { state: 'idle' }
}

/** The rows of a course's history: runs with no stored entry yet first (they are the newest), then the stored entries newest first as given. */
export function mergedRows(
  course: string,
  items: MergedPdf[],
  status: RunnerStatus | null,
): MergedRow[] {
  const stored = new Set(items.map((i) => i.name))
  const titles = new Map(items.map((i) => [i.name, i.title]))
  const fresh: string[] = []
  const keys = [
    ...(status?.inFlight ?? []).map((e) => inFlightKey(e.course, e.lecture, e.kind)),
    ...Object.keys(status?.errors ?? {}),
  ]
  for (const key of keys) {
    const id = parseInFlightKey(key)
    if (id?.kind !== 'merged' || id.course !== course) continue
    if (!stored.has(id.lecture) && !fresh.includes(id.lecture)) fresh.push(id.lecture)
  }
  return [
    ...fresh.map((name) => ({ name, item: null, run: runOf(status, course, name, titles) })),
    ...items.map((item) => ({
      name: item.name,
      item,
      run: runOf(status, course, item.name, titles),
    })),
  ]
}

export type SummaryChip = 'summarizing' | 'summarized' | 'outdated'

/** The summary chip a row shows: a `merged_summary` run on it outranks the stored summary, which is `outdated` once older than the merge. */
export function summaryChip(
  course: string,
  item: MergedPdf,
  inFlight: InFlightEntry[],
): SummaryChip | null {
  const running = inFlight.some(
    (e) => e.kind === 'merged_summary' && e.course === course && e.lecture === item.name,
  )
  if (running) return 'summarizing'
  if (!item.summaryPdf) return null
  return item.summaryStale ? 'outdated' : 'summarized'
}

// A merge made before Markdown snapshots existed cannot be summarized until re-created (docs/MIGRATIONS.md "Merges without a Markdown snapshot").
export const needsRecreate = (item: MergedPdf): boolean => !item.hasMarkdown
