import { describe, expect, it } from 'vitest'
import { NEW, type SectionRow } from '@/features/customize-summary/promptEdits'
import { changedBlocks, linesFor, previewBlocks } from './previewBlocks'

const row = (id: string, over: Partial<SectionRow> = {}): SectionRow => ({
  key: id,
  id,
  kind: 'builtin',
  title: id,
  text: `about ${id}`,
  on: true,
  changed: [],
  deletable: false,
  titleProblem: null,
  ...over,
})
const builtin = (id: string) => (id === 'abstract' ? 'One paragraph.' : null)
const blocks = (rows: SectionRow[]) => previewBlocks(rows, 'normal', builtin)

describe('previewBlocks', () => {
  it('holds the sections that are on, in their order, a new one without a title included', () => {
    const rows = [
      row('summary'),
      row('abstract', { on: false }),
      row('topics', { kind: 'topics' }),
      row(NEW, { key: 'new-1', kind: NEW, title: ' ', text: '' }),
    ]
    expect(blocks(rows).map(({ key, topics, title }) => ({ key, topics, title }))).toEqual([
      { key: 'summary', topics: false, title: 'summary' },
      { key: 'topics', topics: true, title: 'topics' },
      { key: 'new-1', topics: false, title: '' },
    ])
  })

  it('shows the text typed now, and the description of a built-in whose text was emptied', () => {
    const rows = [row('abstract', { text: 'Two lines' }), row('own-1', { kind: 'own', text: ' ' })]
    expect(blocks(rows).map((b) => b.text)).toEqual(['Two lines', ''])
    expect(blocks([row('abstract', { text: ' ' })])[0].text).toBe('One paragraph.')
  })
})

it('linesFor grows with the length and stops growing', () => {
  expect(linesFor('short')).toBeLessThan(linesFor('normal'))
  expect(linesFor('normal')).toBeLessThan(linesFor('long'))
  expect(linesFor({ min: 1, max: 1 })).toBe(linesFor('short'))
  expect(linesFor({ min: 2, max: 8 })).toBe(linesFor('long'))
  expect(linesFor({ min: 20, max: 20 })).toBe(linesFor({ min: 9, max: 11 }))
})

describe('changedBlocks', () => {
  const before = blocks([row('a'), row('b'), row('c')])

  it('finds the section that was added, retitled or rewritten, and both that changed places', () => {
    expect(changedBlocks(before, blocks([row('a'), row('b'), row('c'), row('d')]))).toEqual(['d'])
    expect(changedBlocks(before, blocks([row('a'), row('b', { title: 'x' }), row('c')]))).toEqual([
      'b',
    ])
    expect(changedBlocks(before, blocks([row('a'), row('b'), row('c', { text: 'x' })]))).toEqual([
      'c',
    ])
    expect(changedBlocks(before, blocks([row('a'), row('c'), row('b')]))).toEqual(['c', 'b'])
  })

  it('finds none when nothing changed, a section went, or only the length did', () => {
    expect(changedBlocks(before, before)).toEqual([])
    expect(changedBlocks(before, blocks([row('b'), row('c')]))).toEqual([])
    const long = previewBlocks([row('a'), row('b'), row('c')], 'long', builtin)
    expect(changedBlocks(before, long)).toEqual([])
  })
})
