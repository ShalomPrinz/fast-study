import { describe, expect, it } from 'vitest'
import type { Course } from '@/types'
import { filterCourses, sortCourses } from './courseList'

const course = (name: string, source_url: string | null): Course => ({
  name,
  source_url,
  lectures_only: false,
  lectures: [],
  recitations: [],
  assignments: [],
  skipped: [],
})

const all = [
  course('b-none', null),
  course('A-src', 'u'),
  course('c-src', 'u'),
  course('a-none', null),
]

describe('sortCourses', () => {
  it('puts sourced courses first, keeping order within each group', () => {
    expect(sortCourses(all).map((c) => c.name)).toEqual(['A-src', 'c-src', 'b-none', 'a-none'])
  })
})

describe('filterCourses', () => {
  it('matches a name substring case-insensitively', () => {
    expect(filterCourses(all, 'SRC').map((c) => c.name)).toEqual(['A-src', 'c-src'])
  })
  it('keeps everything for a blank filter and nothing for a miss', () => {
    expect(filterCourses(all, '  ')).toHaveLength(4)
    expect(filterCourses(all, 'zzz')).toEqual([])
  })
})
