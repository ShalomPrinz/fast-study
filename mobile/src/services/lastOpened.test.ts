import { describe, expect, it } from 'vitest'
import { courseFirst } from './lastOpened'
import type { LibraryCourse } from './library'

const courses: LibraryCourse[] = ['A', 'B', 'C'].map((name) => ({
  name,
  lectures: [],
  recitations: [],
}))
const names = (name: string | null) => courseFirst(courses, name).map((course) => course.name)

describe('courseFirst', () => {
  it('moves the named course to the top and keeps the others in order', () => {
    expect(names('C')).toEqual(['C', 'A', 'B'])
    expect(names('A')).toEqual(['A', 'B', 'C'])
  })

  it('keeps the usual order with no name, or one the computer no longer has', () => {
    expect(names(null)).toEqual(['A', 'B', 'C'])
    expect(names('Gone')).toEqual(['A', 'B', 'C'])
  })
})
