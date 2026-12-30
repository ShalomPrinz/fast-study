import type { SummaryPrompt } from '@/types'
import { pagesOf, type SectionRow } from '@/features/customize-summary/promptEdits'

export interface PreviewBlock {
  // Its section row's key.
  key: string
  // The topics have no heading of their own in a summary, only one for each topic.
  topics: boolean
  // Empty while a section has no title yet.
  title: string
  // What the section was asked for.
  text: string
  // How many skeleton lines stand for each piece of generated text.
  lines: number
}

const MIN_LINES = 2
const MAX_LINES = 8

/** How much text stands for a length: a line for each page in the middle of its range. */
export function linesFor(length: SummaryPrompt['length']): number {
  const { min, max } = pagesOf(length)
  return Math.min(MAX_LINES, Math.max(MIN_LINES, Math.floor((min + max) / 2)))
}

/** The demo summary: the sections that are on, in their order, with the text typed now. An emptied built-in
 *  reads as its own description, which is what its summary will follow. */
export function previewBlocks(
  rows: SectionRow[],
  length: SummaryPrompt['length'],
  builtinText: (id: string) => string | null,
): PreviewBlock[] {
  return rows
    .filter((row) => row.on)
    .map((row) => ({
      key: row.key,
      topics: row.kind === 'topics',
      title: row.title.trim(),
      text: row.text.trim() || (builtinText(row.id) ?? ''),
      lines: linesFor(length),
    }))
}

/** The blocks a change was about, to bring into view: the one added, else the first that says something else,
 *  else those that changed places. */
export function changedBlocks(before: PreviewBlock[], now: PreviewBlock[]): string[] {
  const old = new Map(before.map((b) => [b.key, b]))
  const added = now.find((b) => !old.has(b.key))
  if (added) return [added.key]
  const edited = now.find((b) => {
    const was = old.get(b.key)!
    return b.title !== was.title || b.text !== was.text
  })
  if (edited) return [edited.key]
  const kept = new Set(now.map((b) => b.key))
  // A section that was switched off moves the ones after it without being about them.
  const order = before.filter((b) => kept.has(b.key)).map((b) => b.key)
  return now.filter((b, i) => order[i] !== b.key).map((b) => b.key)
}
