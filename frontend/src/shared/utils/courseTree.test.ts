import { describe, it, expect } from 'vitest'
import type { Course, Lecture } from '@/types'
import { lectureTrack, lecturesOnly, lecturesOnlyKind, recitationTrack } from './courseTree'
import { sortLectures } from './lectureSort'

const node = (lectures: string[], recitations: string[], lectures_only: boolean): Course => ({
  name: 'Algebra',
  source_url: null,
  lectures_only,
  // The tree arrives with each list in `sortLectures` order, as SnapshotProvider hands it out.
  lectures: sortLectures(lectures.map((name) => ({ name }) as Lecture)),
  recitations: sortLectures(recitations.map((name) => ({ name }) as Lecture)),
  assignments: [],
  skipped: [],
})

const shown = (c: Course) => lectureTrack(c).map((i) => `${i.kind}:${i.name}`)

describe('lectureTrack', () => {
  it('interleaves by number, a lecture before the recitation of the same number', () => {
    const c = node(['Lecture 2', 'Lecture 1'], ['Recitation 2', 'Recitation 1'], true)
    expect(shown(c)).toEqual([
      'lecture:Lecture 1',
      'recitation:Recitation 1',
      'lecture:Lecture 2',
      'recitation:Recitation 2',
    ])
  })

  it('keeps a lecture and its sub-sessions ahead of the same-numbered recitation', () => {
    const c = node(['Lecture 1.2', 'Lecture 1.1'], ['Recitation 1'], true)
    expect(shown(c)).toEqual([
      'lecture:Lecture 1.1',
      'lecture:Lecture 1.2',
      'recitation:Recitation 1',
    ])
  })

  it('puts unnumbered names after numbered ones, by name', () => {
    const c = node(['Intro', 'Lecture 1'], ['Exam prep', 'Recitation 1'], true)
    expect(shown(c)).toEqual([
      'lecture:Lecture 1',
      'recitation:Recitation 1',
      'recitation:Exam prep',
      'lecture:Intro',
    ])
  })

  it('lists only lectures in a split course, which keeps its recitations apart', () => {
    const c = node(['Lecture 1'], ['Recitation 1'], false)
    expect(shown(c)).toEqual(['lecture:Lecture 1'])
    expect(recitationTrack(c).map((i) => i.name)).toEqual(['Recitation 1'])
  })

  it('leaves a lectures-only course with no recitation list', () => {
    expect(recitationTrack(node(['Lecture 1'], ['Recitation 1'], true))).toEqual([])
  })
})

describe('lecturesOnly', () => {
  it("reads a known course's flag and the new-course default for any other", () => {
    const courses = [node([], [], true)]
    expect(lecturesOnly(courses, 'Algebra', false)).toBe(true)
    expect(lecturesOnly(courses, 'Physics', false)).toBe(false)
    expect(lecturesOnly(courses, 'Physics', true)).toBe(true)
  })
})

describe('assignments as a third track', () => {
  it('never feeds the course header, which counts the lecture track only', () => {
    const c = {
      ...node(['Lecture 1'], [], false),
      assignments: [{ name: 'A1', done: true, files: [] }],
    } as unknown as Course
    expect(shown(c)).toEqual(['lecture:Lecture 1'])
  })
})

describe('lecturesOnlyKind', () => {
  const courses = [node(['L1', 'Shared'], ['R1', 'Shared'], true)]
  it('is a lecture for a new name', () => {
    expect(lecturesOnlyKind(courses, 'Algebra', 'New')).toBe('lecture')
  })
  it('keeps an existing recitation a recitation, ignoring case and surrounding spaces', () => {
    expect(lecturesOnlyKind(courses, 'Algebra', 'R1')).toBe('recitation')
    expect(lecturesOnlyKind(courses, 'Algebra', 'r1')).toBe('recitation')
    expect(lecturesOnlyKind(courses, 'Algebra', '  r1 ')).toBe('recitation')
  })
  it('stays a lecture when a lecture shares the name, in any case', () => {
    expect(lecturesOnlyKind(courses, 'Algebra', 'Shared')).toBe('lecture')
    expect(lecturesOnlyKind(courses, 'Algebra', 'shared')).toBe('lecture')
  })
  it('lets an exact recitation match beat a case-different lecture', () => {
    const split = [node(['r1'], ['R1'], true)]
    expect(lecturesOnlyKind(split, 'Algebra', 'R1')).toBe('recitation')
    expect(lecturesOnlyKind(split, 'Algebra', 'r1')).toBe('lecture')
  })
})
