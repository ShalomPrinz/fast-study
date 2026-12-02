import { describe, it, expect } from 'vitest'
import { doneSnapshot, foldKey, foldTrack, renameInSnapshot, type FoldItem } from './foldTrack'
import type { Course } from '@/types'

const it_ = (name: string, done: boolean): FoldItem => ({ name, done, kind: 'lecture' })
const snap = (items: FoldItem[]) => new Set(items.filter((i) => i.done).map(foldKey))
const shape = (rows: ReturnType<typeof foldTrack>['rows']) =>
  rows.map((r) => (r.type === 'summary' ? `S${r.folded.length}` : r.item.name))

describe('foldTrack', () => {
  it('folds interleaved done items into one summary at the first one', () => {
    const items = [it_('a', false), it_('b', true), it_('c', false), it_('d', true)]
    const { rows } = foldTrack(items, snap(items), false)
    expect(shape(rows)).toEqual(['a', 'S2', 'c'])
    expect(rows[1]).toMatchObject({ type: 'summary', folded: [items[1], items[3]] })
  })

  it('shows only the summary when all are done', () => {
    const items = [it_('a', true), it_('b', true)]
    const { rows } = foldTrack(items, snap(items), false)
    expect(shape(rows)).toEqual(['S2'])
    expect(rows[0].timeline).toBe('tl tl-top-none tl-bottom-none')
  })

  it('folds nothing when none are done', () => {
    const items = [it_('a', false), it_('b', false)]
    expect(shape(foldTrack(items, snap(items), false).rows)).toEqual(['a', 'b'])
  })

  it('keeps an item done after the snapshot visible', () => {
    const before = [it_('a', true), it_('b', false)]
    const now = [it_('a', true), it_('b', true)]
    expect(shape(foldTrack(now, snap(before), false).rows)).toEqual(['S1', 'b'])
  })

  it('unfolds an item un-done after the snapshot', () => {
    const before = [it_('a', true), it_('b', true)]
    const now = [it_('a', true), it_('b', false)]
    expect(shape(foldTrack(now, snap(before), false).rows)).toEqual(['S1', 'b'])
  })

  it('keys by kind, so a same-named recitation is not folded', () => {
    const lec = it_('x', true)
    const rec: FoldItem = { name: 'x', done: true, kind: 'recitation' }
    expect(shape(foldTrack([lec, rec], new Set([foldKey(lec)]), false).rows)).toEqual(['S1', 'x'])
  })

  it('shows every item after the summary when expanded', () => {
    const items = [it_('a', false), it_('b', true), it_('c', true)]
    expect(shape(foldTrack(items, snap(items), true).rows)).toEqual(['a', 'S2', 'b', 'c'])
  })

  it('counts the summary as done in the timeline and keeps current at the first not-done item', () => {
    const items = [it_('a', true), it_('b', false), it_('c', false)]
    const { rows } = foldTrack(items, snap(items), false)
    expect(rows.map((r) => r.timeline)).toEqual([
      'tl tl-top-none tl-bottom-done',
      'tl tl-top-done tl-bottom-todo',
      'tl tl-top-todo tl-bottom-none',
    ])
  })

  it('lets pending rows lengthen the line without folding', () => {
    const items = [it_('a', true)]
    const { rows, pending } = foldTrack(items, snap(items), false, 1)
    expect(shape(rows)).toEqual(['S1'])
    expect(rows[0].timeline).toBe('tl tl-top-none tl-bottom-todo')
    expect(pending).toEqual(['tl tl-top-todo tl-bottom-none'])
  })

  it('draws a solid line from the summary to a newly done item below it', () => {
    const before = [it_('a', true), it_('b', false), it_('c', false)]
    const now = [it_('a', true), it_('b', true), it_('c', false)]
    const { rows } = foldTrack(now, snap(before), false)
    expect(shape(rows)).toEqual(['S1', 'b', 'c'])
    expect(rows[0].timeline).toContain('tl-bottom-done')
    expect(rows[1].timeline).toBe('tl tl-top-done tl-bottom-done')
  })
})

describe('doneSnapshot', () => {
  it('records done lectures, recitations and assignments by kind', () => {
    const l = (name: string, done: boolean) => ({ name, done })
    const course = {
      lectures: [l('L1', true), l('L2', false)],
      recitations: [l('R1', true)],
      lectures_only: false,
      assignments: [l('A1', true)],
    } as unknown as Course
    expect([...doneSnapshot(course)].sort()).toEqual([
      'assignment::A1',
      'lecture::L1',
      'recitation::R1',
    ])
  })
})

describe('renameInSnapshot', () => {
  const snap = new Set(['lecture::a', 'recitation::a'])
  it('keeps a folded item folded under its new name', () => {
    const next = renameInSnapshot(snap, 'lecture', 'a', 'b')
    expect([...next].sort()).toEqual(['lecture::b', 'recitation::a'])
  })
  it('leaves an item outside the snapshot out', () => {
    expect(renameInSnapshot(snap, 'lecture', 'c', 'd')).toBe(snap)
  })
  it('leaves the same name in another kind alone', () => {
    expect(renameInSnapshot(snap, 'recitation', 'a', 'b').has('lecture::a')).toBe(true)
  })
})
