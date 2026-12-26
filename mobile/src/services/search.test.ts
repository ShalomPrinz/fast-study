import { describe, expect, it } from 'vitest'
import { textPath, type LibraryCourse, type LibraryLecture } from './library'
import { displayText, searchLibrary } from './search'

const lecture = (
  course: string,
  name: string,
  kind: LibraryLecture['kind'] = 'lecture',
): LibraryLecture => ({
  course,
  name,
  kind,
  hasSummary: true,
  pdf: null,
  text: null,
  driveUrl: null,
})

const course = (name: string, lectures: string[], recitations: string[] = []): LibraryCourse => ({
  name,
  lectures: lectures.map((l) => lecture(name, l)),
  recitations: recitations.map((l) => lecture(name, l, 'recitation')),
})

describe('displayText', () => {
  it('drops line markers and paired emphasis', () => {
    expect(displayText('## 1. **מיון** מהיר\n\n- __bold__ a\r\n> quote')).toBe(
      'מיון מהיר\n\nbold a\nquote',
    )
  })

  it('leaves math, code, escapes, unpaired markers and snake__case__names as written', () => {
    const line = 'a `x**y**` $a**b**|c|$ \\** snake__case__name 2 ** 3 | 4'
    expect(displayText(line)).toBe(line)
  })

  it('sets the cells of a row apart and blanks its separator row', () => {
    expect(displayText('| שם | **זמן** |\n|:---|---:|\n| `a|b` | $|x|$ |')).toBe(
      'שם · זמן\n\n`a|b` · $|x|$',
    )
  })
})

describe('searchLibrary', () => {
  // One lecture with this summary, and the snippet its search gives.
  const snippetFor = (markdown: string, query: string) => {
    const texts = new Map([[textPath(lecture('C', 'L')), displayText(markdown)]])
    return searchLibrary([course('C', ['L'])], (p) => texts.get(p), query)[0]?.lectures[0].snippet
  }

  it('groups by course in order, one result per lecture, recitations last', () => {
    const courses = [course('A', ['L1', 'L2'], ['R1']), course('B', ['L1']), course('C', ['L1'])]
    const texts = new Map([
      [textPath(lecture('A', 'L2')), 'a heap. The heap again.'],
      [textPath(lecture('A', 'R1', 'recitation')), 'heap'],
      [textPath(lecture('B', 'L1')), 'none'],
      [textPath(lecture('C', 'L1')), 'Heap'],
    ])
    const found = searchLibrary(courses, (p) => texts.get(p), 'heap')
    expect(found.map((c) => [c.name, c.lectures.map((l) => l.lecture.name)])).toEqual([
      ['A', ['L2', 'R1']],
      ['C', ['L1']],
    ])
    expect(found[0].lectures[0].snippet).toEqual(['a ', 'heap', '.'])
  })

  it('finds a lecture by its name alone, with no text held', () => {
    const found = searchLibrary([course('A', ['Lecture 1', 'Other'])], () => undefined, 'lect')
    expect(found[0].lectures).toEqual([
      { lecture: lecture('A', 'Lecture 1'), name: ['', 'Lect', 'ure 1'], snippet: null },
    ])
  })

  it('finds nothing for an empty query, and takes regex characters as they are', () => {
    expect(searchLibrary([course('A', ['L'])], () => 'x', '  ')).toEqual([])
    expect(snippetFor('f(x) = a.c', '(x)')).toEqual(['f', '(x)', ' = a.'])
    expect(snippetFor('abc', 'a.c')).toBeUndefined()
  })

  it('matches a space in the query on any whitespace, a line break too', () => {
    expect(snippetFor('**עץ**   בינארי', ' עץ  בינארי ')).toEqual(['', 'עץ בינארי', ''])
    expect(snippetFor('עץ\nבינארי', 'עץ בינארי')).toEqual(['', 'עץ\nבינארי', ''])
  })

  it('shows the sentence, with each match in it marked', () => {
    expect(snippetFor('First one. Sort by sort: more', 'sort')).toEqual([
      '',
      'Sort',
      ' by ',
      'sort',
      ':',
    ])
    expect(snippetFor('# Title\n- an item\nnext', 'item')).toEqual(['an ', 'item', ''])
  })

  it('shows a table row whole', () => {
    expect(snippetFor('| a. b | sort | c: d |', 'sort')).toEqual(['a. b · ', 'sort', ' · c: d'])
  })

  it('cuts a long sentence around the match, between words', () => {
    const words = Array.from({ length: 100 }, (_, i) => `word${i}`).join(' ')
    const long = (query: string) => snippetFor(words, query)!.join('')
    const middle = long('word50')
    expect(middle).toMatch(/^…word\d+ .*word50 .* word\d+…$/)
    expect(middle.length).toBeLessThanOrEqual(162)
    expect(middle.length).toBeGreaterThan(140)
    expect(long('word0 ')).toMatch(/^word0 .* word\d+…$/)
    expect(long('word99')).toMatch(/^…word\d+ .* word99$/)
    expect(long('word99').length).toBeGreaterThan(140)
  })

  it('cuts inside a word longer than the snippet', () => {
    const snippet = snippetFor(`${'a'.repeat(300)}X${'b'.repeat(300)}`, 'x')!
    expect(snippet.join('').length).toBe(162)
    expect(snippet[1]).toBe('X')
  })
})
