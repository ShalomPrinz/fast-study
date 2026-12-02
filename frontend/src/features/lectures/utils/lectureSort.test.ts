import { describe, it, expect } from 'vitest'
import { sortLectures } from './lectureSort'

const names = (...ns: string[]) => ns.map((name) => ({ name }))
const sorted = (...ns: string[]) => sortLectures(names(...ns)).map((x) => x.name)

describe('sortLectures', () => {
  it('orders by number, then sub-number, then natural name; unnumbered last', () => {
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

  it('leaves the input untouched', () => {
    const input = names('Lecture 2', 'Lecture 1')
    sortLectures(input)
    expect(input.map((x) => x.name)).toEqual(['Lecture 2', 'Lecture 1'])
  })
})
