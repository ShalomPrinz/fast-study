import { describe, it, expect } from 'vitest'
import type { SummaryPrompt, SummarySection } from '@/types'
import {
  dueFields,
  fieldPatch,
  isCustomized,
  movedOrder,
  parsePages,
  pruneTyped,
  resetPatch,
  sectionRows,
  textToSend,
  withPatch,
  type Typed,
} from './promptEdits'

const section = (id: string, over: Partial<SummarySection> = {}): SummarySection => ({
  id,
  kind: 'builtin',
  title: id,
  text: null,
  on: true,
  changed: [],
  deletable: false,
  ...over,
})
const settings = (over: Partial<SummaryPrompt> = {}): SummaryPrompt => ({
  sections: [section('abstract'), section('own-1', { kind: 'own', text: 'five questions' })],
  length: 'normal',
  instructions: '',
  changed: [],
  ...over,
})
const builtin = (id: string) => (id === 'abstract' ? 'One paragraph.' : null)

describe('textToSend', () => {
  it('sends a built-in back to its own wording when emptied or put back', () => {
    expect(textToSend(' ', 'One paragraph.')).toBeNull()
    expect(textToSend('One paragraph. ', 'One paragraph.')).toBeNull()
    expect(textToSend('Two paragraphs.', 'One paragraph.')).toBe('Two paragraphs.')
  })
  it("keeps the user's own section as typed, empty included", () => {
    expect(textToSend('', null)).toBe('')
  })
})

describe('parsePages', () => {
  it.each([
    ['1', 1],
    ['20', 20],
    [' 7 ', 7],
    ['0', null],
    ['21', null],
    ['', null],
    ['2.5', null],
    ['-3', null],
    ['1e1', null],
  ])('%j -> %j', (typed, pages) => expect(parsePages(typed)).toBe(pages))
})

describe('fieldPatch', () => {
  it('builds the change of the one box', () => {
    expect(fieldPatch('title:own-1', ' Terms ', builtin)).toEqual({
      sections: { 'own-1': { title: 'Terms' } },
    })
    expect(fieldPatch('text:abstract', '', builtin)).toEqual({
      sections: { abstract: { text: null } },
    })
    expect(fieldPatch('pages', '5', builtin)).toEqual({ length: 5 })
    expect(fieldPatch('instructions', '', builtin)).toEqual({ instructions: '' })
  })
  it('has none for a value that cannot be stored', () => {
    expect(fieldPatch('title:own-1', '  ', builtin)).toBeNull()
    expect(fieldPatch('pages', '99', builtin)).toBeNull()
  })
})

describe('dueFields', () => {
  const typed: Typed = {
    'title:own-1': { value: 'Ter', state: 'unsaved' },
    'text:abstract': { value: '', state: 'unsaved' },
    instructions: { value: 'more', state: 'unsaved' },
    pages: { value: '4', state: 'sending' },
  }
  it('holds a half-typed title and an emptied built-in while the user is in them', () => {
    expect(dueFields(typed, 'title:own-1', builtin)).toEqual(['text:abstract', 'instructions'])
    expect(dueFields(typed, 'text:abstract', builtin)).toEqual(['title:own-1', 'instructions'])
  })
  it('sends other text while it is typed, and all of it once left', () => {
    expect(dueFields(typed, 'instructions', builtin)).toContain('instructions')
    expect(dueFields(typed, null, builtin)).toHaveLength(3)
  })
  it('does not repeat a refused title', () => {
    const refused = { message: '', code: 'summary_section_title_taken' }
    expect(
      dueFields({ 'title:own-1': { value: 'x', state: 'unsaved', refused } }, null, builtin),
    ).toEqual([])
  })
})

describe('pruneTyped', () => {
  it('lets go of stored text once its box is left, and of a section that is gone', () => {
    const typed: Typed = {
      'text:abstract': { value: 'a', state: 'saved' },
      instructions: { value: 'b', state: 'saved' },
      'text:own-1': { value: 'c', state: 'unsaved' },
      'text:own-9': { value: 'd', state: 'unsaved' },
    }
    expect(Object.keys(pruneTyped(typed, 'instructions', settings()))).toEqual([
      'instructions',
      'text:own-1',
    ])
  })
})

describe('withPatch', () => {
  it('shows a switch, an order and a length before they are stored', () => {
    const next = withPatch(settings(), {
      sections: { abstract: { on: false } },
      order: ['own-1', 'abstract'],
      length: 6,
    })
    expect(next.sections.map((s) => [s.id, s.on])).toEqual([
      ['own-1', true],
      ['abstract', false],
    ])
    expect(next.length).toBe(6)
  })
  it('keeps what a way back would restore until the answer says it', () => {
    const now = settings({ length: 'long' })
    expect(withPatch(now, { length: null, order: null })).toEqual(now)
  })
  it('puts a section the order does not name last', () => {
    const next = withPatch(settings(), { order: ['own-1'] })
    expect(next.sections.map((s) => s.id)).toEqual(['own-1', 'abstract'])
  })
})

describe('sectionRows', () => {
  const names = { name: (id: string) => (id === 'abstract' ? 'Abstract' : null), text: builtin }
  const draft = { key: 'new-1', title: '', text: '', sending: false }

  it('shows typed text over stored, and the described wording of an unedited built-in', () => {
    const typed: Typed = { 'text:own-1': { value: 'six', state: 'unsaved' } }
    const [abstract, own] = sectionRows(settings(), typed, null, {}, names)
    expect([abstract.title, abstract.text]).toEqual(['Abstract', 'One paragraph.'])
    expect([own.title, own.text]).toEqual(['own-1', 'six'])
  })
  it('keeps a new section in its row once it is stored', () => {
    const before = sectionRows(settings({ sections: [] }), {}, draft, {}, names)
    const after = sectionRows(settings(), {}, null, { 'own-1': 'new-1' }, names)
    expect(after[1].key).toBe(before[0].key)
  })
  it('asks for a title only once there is text to lose', () => {
    const problem = (over: object) =>
      sectionRows(settings({ sections: [] }), {}, { ...draft, ...over }, {}, names)[0].titleProblem
    expect(problem({})).toBeNull()
    expect(problem({ text: 'questions' })).toBe('blank')
  })
})

describe('movedOrder', () => {
  it('swaps with the neighbour and stops at the ends', () => {
    expect(movedOrder(['a', 'b', 'c'], 'b', -1)).toEqual(['b', 'a', 'c'])
    expect(movedOrder(['a', 'b', 'c'], 'b', 1)).toEqual(['a', 'c', 'b'])
    expect(movedOrder(['a', 'b'], 'a', -1)).toEqual(['a', 'b'])
  })
})

it('resetPatch gives back only the fields the scope changed', () => {
  expect(resetPatch('abstract', ['on', 'text'])).toEqual({
    sections: { abstract: { on: null, text: null } },
  })
})

it('isCustomized counts a part of its own, a changed section and one made there', () => {
  expect(isCustomized(null)).toBe(false)
  expect(isCustomized(settings())).toBe(false)
  expect(isCustomized(settings({ changed: ['length'] }))).toBe(true)
  expect(isCustomized(settings({ sections: [section('abstract', { changed: ['on'] })] }))).toBe(
    true,
  )
  expect(isCustomized(settings({ sections: [section('c', { deletable: true })] }))).toBe(true)
})
