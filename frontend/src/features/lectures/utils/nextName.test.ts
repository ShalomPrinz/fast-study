import { describe, it, expect } from 'vitest'
import type { Course, Lecture } from '@/types'
import { latestName, parseLectureNumber, suggestName } from './nextName'

const lecture = (name: string) => ({ name }) as Lecture

const course = (
  lectures: string[],
  recitations: string[] = [],
  lectures_only = false,
): Course[] => [
  {
    name: 'Algebra',
    source_url: null,
    lectures_only,
    lectures: lectures.map(lecture),
    recitations: recitations.map(lecture),
    assignments: [],
    skipped: [],
  },
]

describe('parseLectureNumber', () => {
  it.each([
    ['הרצאה 3', 'הרצאה', 3, null],
    ['שיעור 11 — מבוא', 'שיעור', 11, null],
    ['הרצאה 1.2', 'הרצאה', 1, 2],
    ['Lecture 3 (part b)', 'Lecture', 3, null],
    ['CS 101 Lecture 3', 'CS 101 Lecture', 3, null],
    ['Week 2 Lecture 5', 'Week 2 Lecture', 5, null],
    ['שיעור 3 — פרק 2', 'שיעור', 3, null],
    ['Lecture 4.1 part 2', 'Lecture', 4, 1],
    ['Intro 3', 'Intro', 3, null],
  ])('%s', (name, prefix, n, sub) => {
    expect(parseLectureNumber(name)).toEqual({ prefix, n, sub })
  })

  it.each(['סיכום 2024', 'Intro', '', '3'])('has no number: %s', (name) => {
    expect(parseLectureNumber(name)).toBeNull()
  })
})

describe('latestName', () => {
  it('picks the highest number, then the highest sub, whatever the array order', () => {
    expect(latestName(['הרצאה 2', 'הרצאה 10', 'הרצאה 4'], 'lecture')?.n).toBe(10)
    expect(latestName(['Lecture 5.2', 'Lecture 5', 'Lecture 5.1'], 'lecture')?.sub).toBe(2)
  })

  it('rejects a sub-session form for recitations, which have none', () => {
    expect(latestName(['תרגול 3.1'], 'recitation')).toBeNull()
    expect(latestName(['תרגול 3'], 'recitation')).toMatchObject({ prefix: 'תרגול', n: 3 })
  })

  it('is null when no name carries a number', () => {
    expect(latestName([], 'lecture')).toBeNull()
    expect(latestName(['intro', '2024'], 'lecture')).toBeNull()
  })
})

describe('suggestName', () => {
  it('reuses the English prefix a course already established', () => {
    expect(suggestName(course(['Lecture 7']), 'Algebra', 'lecture')).toBe('Lecture 8')
    expect(suggestName(course([], ['Recitation 4']), 'Algebra', 'recitation')).toBe('Recitation 5')
  })

  it('treats a bare number as no lecture name and falls back', () => {
    expect(suggestName(course(['3']), 'Algebra', 'lecture')).toBe('Lecture 1')
  })

  it('reuses a Hebrew prefix the same way', () => {
    expect(suggestName(course(['הרצאה 3']), 'Algebra', 'lecture')).toBe('הרצאה 4')
    expect(suggestName(course([], ['תרגול 1']), 'Algebra', 'recitation')).toBe('תרגול 2')
  })

  it('follows the latest name in a course that mixes languages', () => {
    expect(suggestName(course(['Lecture 2', 'הרצאה 5']), 'Algebra', 'lecture')).toBe('הרצאה 6')
    expect(suggestName(course(['הרצאה 5', 'Lecture 9']), 'Algebra', 'lecture')).toBe('Lecture 10')
  })

  it('offers the second half of a split session, then moves on', () => {
    expect(suggestName(course(['הרצאה 4.1']), 'Algebra', 'lecture')).toBe('הרצאה 4.2')
    expect(suggestName(course(['הרצאה 4.2']), 'Algebra', 'lecture')).toBe('הרצאה 5')
  })

  it('falls back to the UI locale when the course has nothing to copy', () => {
    expect(suggestName(course([]), 'Algebra', 'lecture')).toBe('Lecture 1')
    expect(suggestName(course([]), 'Algebra', 'recitation')).toBe('Recitation 1')
    expect(suggestName(course(['intro']), 'Algebra', 'lecture')).toBe('Lecture 1')
  })

  it('has nothing to suggest for a course that is not in the tree', () => {
    expect(suggestName(course([]), 'Missing', 'lecture')).toBe('')
    expect(suggestName(course([]), 'Missing', 'recitation')).toBe('Recitation 1')
  })
})

describe('suggestName in a lectures-only course', () => {
  it('numbers the next lecture past its recitations, keeping the lectures prefix', () => {
    expect(
      suggestName(
        course(['Lecture 1'], ['Recitation 1', 'Recitation 2'], true),
        'Algebra',
        'lecture',
      ),
    ).toBe('Lecture 3')
    expect(
      suggestName(course(['Lecture 1', 'Lecture 2'], ['Recitation 1'], true), 'Algebra', 'lecture'),
    ).toBe('Lecture 3')
  })

  it('falls back to the lecture prefix when only recitations exist', () => {
    expect(suggestName(course([], ['תרגול 4'], true), 'Algebra', 'lecture')).toMatch(/ 5$/)
    expect(suggestName(course([], ['תרגול 4'], true), 'Algebra', 'lecture')).not.toMatch(/^תרגול/)
  })

  it('moves past a recitation that shares the newest lecture number, sub-sessions included', () => {
    expect(suggestName(course(['L 3.1'], ['R 3'], true), 'Algebra', 'lecture')).toBe('L 4')
    expect(
      suggestName(course(['הרצאה 1', 'הרצאה 2.1'], ['תרגול 3'], true), 'Algebra', 'lecture'),
    ).toBe('הרצאה 4')
  })

  it('ignores recitations in a split course', () => {
    expect(suggestName(course(['Lecture 1'], ['Recitation 7']), 'Algebra', 'lecture')).toBe(
      'Lecture 2',
    )
  })
})
