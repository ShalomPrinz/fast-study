import { describe, expect, it } from 'vitest'
import { compareLectures } from './lectureOrder'

const sorted = (...names: string[]) =>
  names
    .map((name) => ({ name, kind: 'lecture' as const }))
    .sort(compareLectures)
    .map((l) => l.name)

describe('compareLectures', () => {
  // The list and the order of the desktop's own test (frontend's lectureSort.test.ts).
  it('orders by number, then sub-number, then name; unnumbered last', () => {
    expect(
      sorted(
        'סיכום 2024',
        'Week 2 Lecture 5',
        'Lecture 10',
        'Lecture 1.10',
        'Lecture 2',
        'Lecture 1.2',
        'Lecture 1',
        'Intro',
        'Lecture 3 (part b)',
        'Lecture 3',
        'שיעור 11 — מבוא',
        'Intro 3',
      ),
    ).toEqual([
      'Lecture 1',
      'Lecture 1.2',
      'Lecture 1.10',
      'Lecture 2',
      'Intro 3',
      'Lecture 3',
      'Lecture 3 (part b)',
      'Week 2 Lecture 5',
      'Lecture 10',
      'שיעור 11 — מבוא',
      'Intro',
      'סיכום 2024',
    ])
  })

  it('puts a recitation after every lecture of its number, and before the next number', () => {
    const items = [
      { name: 'תרגול 1', kind: 'recitation' as const },
      { name: 'הרצאה 2', kind: 'lecture' as const },
      { name: 'הרצאה 1.2', kind: 'lecture' as const },
      { name: 'הרצאה 1', kind: 'lecture' as const },
    ]
    expect(items.sort(compareLectures).map((l) => l.name)).toEqual([
      'הרצאה 1',
      'הרצאה 1.2',
      'תרגול 1',
      'הרצאה 2',
    ])
  })

  it('leaves a name that is only a number after the numbered ones', () => {
    expect(sorted('2', 'Lecture 7')).toEqual(['Lecture 7', '2'])
  })
})
