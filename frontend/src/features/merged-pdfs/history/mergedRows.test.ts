import { describe, it, expect } from 'vitest'
import type { InFlightEntry, MergedPdf, RunError, RunnerStatus } from '@/types'
import { mergedRows, needsRecreate, summaryChip } from './mergedRows'

const item = (name: string): MergedPdf => ({
  name,
  title: name,
  createdAt: '2026-11-01T10:00:00Z',
  stale: false,
  hasMarkdown: true,
  summaryPdf: false,
  summaryMtime: null,
  summaryStale: false,
  parts: [],
})
const run = (name: string, waiting = false, course = 'C'): InFlightEntry => ({
  course,
  lecture: name,
  kind: 'merged',
  step: 'merge_pdf',
  startedAt: '2026-11-01T10:00:00Z',
  waiting,
})
const error: RunError = {
  step: 'merge_pdf',
  message: 'x',
  code: 'merge_pdf_failed',
  params: {},
  provider: null,
  blocked: false,
  retry: null,
}
const status = (inFlight: InFlightEntry[], errors: RunnerStatus['errors'] = {}): RunnerStatus => ({
  runner: { running: false, total: 0, done: 0, lastError: null },
  inFlight,
  queue: [],
  overviewRunning: [],
  notices: [],
  errors,
})

describe('mergedRows', () => {
  it('is idle for every stored entry with no status', () => {
    const rows = mergedRows('C', [item('a'), item('b')], null)
    expect(rows.map((r) => [r.name, r.run.state])).toEqual([
      ['a', 'idle'],
      ['b', 'idle'],
    ])
  })

  it('tells a merge waiting on the course lock from one running', () => {
    const rows = mergedRows('C', [item('a'), item('b')], status([run('a', true), run('b')]))
    expect(rows.map((r) => r.run.state)).toEqual(['waiting', 'running'])
  })

  it('shows a failed run beside its stored entry, and prefers a live run over the old error', () => {
    const errors = { 'C||a||merged': error, 'C||b||merged': error }
    const rows = mergedRows('C', [item('a'), item('b')], status([run('b')], errors))
    expect(rows.map((r) => r.run.state)).toEqual(['failed', 'running'])
  })

  it('puts a first creation, which has no stored entry, above the history', () => {
    const rows = mergedRows('C', [item('a')], status([run('new')], { 'C||bad||merged': error }))
    expect(rows.map((r) => [r.name, r.item === null, r.run.state])).toEqual([
      ['new', true, 'running'],
      ['bad', true, 'failed'],
      ['a', false, 'idle'],
    ])
  })

  it('lists a first creation once when it is both running and carries an old error', () => {
    const rows = mergedRows('C', [], status([run('n')], { 'C||n||merged': error }))
    expect(rows).toHaveLength(1)
  })

  it("ignores other courses' runs and the lecture runs of this one", () => {
    const lecture: InFlightEntry = { ...run('x'), kind: 'lecture', step: 'pdf' }
    const rows = mergedRows('C', [], status([run('o', false, 'D'), lecture]))
    expect(rows).toEqual([])
  })
})

describe('mergedRows run size', () => {
  it('carries the backend size into a running run, null while unknown', () => {
    const sized = { ...run('a'), size: 1234 }
    expect(mergedRows('C', [], status([sized]))[0].run).toMatchObject({
      state: 'running',
      size: 1234,
    })
    expect(mergedRows('C', [], status([run('a')]))[0].run).toMatchObject({
      state: 'running',
      size: null,
    })
    expect(mergedRows('C', [], status([{ ...run('a'), size: null }]))[0].run).toMatchObject({
      size: null,
    })
  })
})

describe('summaryChip', () => {
  const summarizing = (name: string, course = 'C'): InFlightEntry => ({
    ...run(name, false, course),
    kind: 'merged_summary',
    step: 'summarize',
  })
  const done = { ...item('a'), summaryPdf: true, summaryMtime: 5 }

  it('is null with no summary and no run', () => {
    expect(summaryChip('C', item('a'), [])).toBeNull()
  })
  it('is summarized for a current summary, outdated for a stale one', () => {
    expect(summaryChip('C', done, [])).toBe('summarized')
    expect(summaryChip('C', { ...done, summaryStale: true }, [])).toBe('outdated')
  })
  it('lets a running summary outrank the stored one', () => {
    expect(summaryChip('C', { ...done, summaryStale: true }, [summarizing('a')])).toBe(
      'summarizing',
    )
    expect(summaryChip('C', item('a'), [summarizing('a')])).toBe('summarizing')
  })
  it("ignores another merge's, another course's and a plain merge run", () => {
    expect(summaryChip('C', done, [summarizing('b'), summarizing('a', 'D'), run('a')])).toBe(
      'summarized',
    )
  })
})

describe('waiting text source', () => {
  const summary = (name: string, waiting = false): InFlightEntry => ({
    ...run(name, waiting),
    kind: 'merged_summary',
    step: 'summarize',
  })
  const waitingOn = (rows: ReturnType<typeof mergedRows>, name: string) => {
    const r = rows.find((x) => x.name === name)?.run
    return r?.state === 'waiting' ? r.on : null
  }

  it('names the merge whose summary is running', () => {
    const items = [{ ...item('a'), title: 'Alpha' }, item('b')]
    const rows = mergedRows('C', items, status([summary('a'), run('b', true)]))
    expect(waitingOn(rows, 'b')).toEqual({ kind: 'summary', title: 'Alpha' })
  })

  it('falls back to the file name when the summarized merge is not listed', () => {
    const rows = mergedRows('C', [item('b')], status([summary('gone'), run('b', true)]))
    expect(waitingOn(rows, 'b')).toEqual({ kind: 'summary', title: 'gone' })
  })

  it('keeps the merge wording with no summary running, another course, or only a waiting one', () => {
    const waitingRun = status([run('b', true)])
    expect(waitingOn(mergedRows('C', [item('b')], waitingRun), 'b')).toEqual({ kind: 'merge' })
    const other = status([{ ...summary('a'), course: 'D' }, run('b', true)])
    expect(waitingOn(mergedRows('C', [item('b')], other), 'b')).toEqual({ kind: 'merge' })
    const queued = status([summary('a', true), run('b', true)])
    expect(waitingOn(mergedRows('C', [item('b')], queued), 'b')).toEqual({ kind: 'merge' })
  })
})

describe('needsRecreate', () => {
  it('is true only for a merge with no Markdown snapshot', () => {
    expect(needsRecreate(item('a'))).toBe(false)
    expect(needsRecreate({ ...item('a'), hasMarkdown: false })).toBe(true)
  })
})
