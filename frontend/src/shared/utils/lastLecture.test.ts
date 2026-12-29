import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Course, Lecture } from '@/types'
import {
  lastLectureCourse,
  lastLectureRoute,
  lectureToRemember,
  readLastLecture,
  writeLastLecture,
} from './lastLecture'
import { courseRoute, lectureRoute } from '@/shared/utils/url'

// A Map-backed stand-in: the helpers only need `getItem`/`setItem`, not a DOM.
beforeEach(() => {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  })
})

const lecture = (name: string) => ({ name }) as Lecture
const courses: Course[] = [
  {
    name: 'אלגברה',
    source_url: null,
    lectures_only: false,
    lectures: [lecture('Lecture 1')],
    recitations: [lecture('Recitation 1')],
    assignments: [],
    skipped: [],
  },
]

it("lastLectureCourse is the last lecture's while the tree has it, else the first", () => {
  const two = [...courses, { ...courses[0], name: 'C' }]
  const stored = (course: string) => ({ course, lecture: 'Lecture 1', kind: 'lecture' }) as const
  expect(lastLectureCourse(two, stored('C'))?.name).toBe('C')
  expect(lastLectureCourse(two, stored('gone'))?.name).toBe('אלגברה')
  expect(lastLectureCourse(two, null)?.name).toBe('אלגברה')
  expect(lastLectureCourse([], stored('C'))).toBeUndefined()
})

describe('lastLectureRoute', () => {
  it('routes to a stored lecture the tree still has', () => {
    writeLastLecture({ course: 'אלגברה', lecture: 'Recitation 1', kind: 'recitation' })
    expect(lastLectureRoute(courses, readLastLecture())).toBe(
      `/${encodeURIComponent('אלגברה')}/Recitation%201?kind=recitation`,
    )
  })

  it('falls back home once the stored lecture was renamed away', () => {
    writeLastLecture({ course: 'אלגברה', lecture: 'Lecture 9', kind: 'lecture' })
    expect(lastLectureRoute(courses, readLastLecture())).toBe('/')
  })

  it('falls back home when nothing was stored', () => {
    expect(readLastLecture()).toBeNull()
    expect(lastLectureRoute(courses, null)).toBe('/')
  })
})

describe('readLastLecture', () => {
  it('ignores malformed JSON and wrong shapes', () => {
    localStorage.setItem('fastStudyLastLecture', '{not json')
    expect(readLastLecture()).toBeNull()
    localStorage.setItem('fastStudyLastLecture', '{"course":"a","lecture":"b","kind":"x"}')
    expect(readLastLecture()).toBeNull()
  })
})

describe('lectureToRemember', () => {
  it('ignores the course overview, which also fits /:course/:lecture/*', () => {
    expect(lectureToRemember(courseRoute('Algebra'), 'lecture')).toBeNull()
  })

  it('remembers a lecture of a course literally named course', () => {
    expect(lectureToRemember('/course/Lecture 1', 'lecture')).toEqual({
      course: 'course',
      lecture: 'Lecture 1',
      kind: 'lecture',
    })
    expect(lectureToRemember('/course/Lecture 1/edit', 'lecture')?.lecture).toBe('Lecture 1')
    expect(lectureToRemember(courseRoute('course'), 'lecture')).toBeNull()
  })

  it('remembers a lecture page with the given kind', () => {
    expect(lectureToRemember('/Algebra/Lecture 1', 'recitation')).toEqual({
      course: 'Algebra',
      lecture: 'Lecture 1',
      kind: 'recitation',
    })
  })

  it('ignores the lectures home', () => {
    expect(lectureToRemember('/', 'lecture')).toBeNull()
  })

  it('decodes names the way lectureRoute encodes them', () => {
    const route = lectureRoute('אלגברה', 'Lecture 1', 'lecture')
    expect(lectureToRemember(route, 'lecture')).toEqual({
      course: 'אלגברה',
      lecture: 'Lecture 1',
      kind: 'lecture',
    })
  })

  it('round-trips a lecture page through storage back to its route', () => {
    const route = lectureRoute('אלגברה', 'Lecture 1', 'lecture')
    writeLastLecture(lectureToRemember(route, 'lecture')!)
    expect(lastLectureRoute(courses, readLastLecture())).toBe(route)
  })
})

describe('lectureToRemember', () => {
  it('remembers nothing on the merged pages, which also fit the lecture prefix', () => {
    expect(lectureToRemember('/course/algebra/merged', 'lecture')).toBeNull()
    expect(lectureToRemember('/course/algebra/merged/new', 'lecture')).toBeNull()
  })
  it('still remembers a lecture path', () => {
    expect(lectureToRemember('/algebra/Lecture%201', 'lecture')).toEqual({
      course: 'algebra',
      lecture: 'Lecture 1',
      kind: 'lecture',
    })
  })
})
