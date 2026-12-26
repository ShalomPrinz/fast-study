import { describe, expect, it } from 'vitest'
import type { Course, Lecture } from '@/types'
import { groupByCourse, lecturePath, libraryOf, pdfPath, type LibraryLecture } from './library'

function lecture(name: string, files: Partial<Record<string, object>> = {}): Lecture {
  return {
    name,
    files: {
      'summary.md': { exists: false, size: null, mtime: null },
      'drive_url.txt': { exists: false, size: null, mtime: null },
      ...files,
    },
  } as unknown as Lecture
}

function course(
  name: string,
  lectures: Lecture[],
  recitations: Lecture[] = [],
  lectures_only = false,
) {
  return { name, lectures, recitations, lectures_only } as unknown as Course
}

const SUMMARY = { 'summary.md': { exists: true, size: 10, mtime: 1 } }

describe('libraryOf', () => {
  it('sorts courses by name and lectures from the first on by their number', () => {
    const [a, b] = libraryOf([
      course('Calculus 2', [lecture('Lecture 2'), lecture('Lecture 10'), lecture('Lecture 9')]),
      course('Algebra', []),
    ])
    expect(a.name).toBe('Algebra')
    expect(b.lectures.map((l) => l.name)).toEqual(['Lecture 2', 'Lecture 9', 'Lecture 10'])
  })

  it('keeps recitations apart unless the course lists them among its lectures', () => {
    const apart = libraryOf([course('C', [lecture('Lecture 1')], [lecture('Recitation 1')])])[0]
    expect(apart.recitations.map((l) => l.kind)).toEqual(['recitation'])

    const joined = libraryOf([
      course('C', [lecture('Lecture 1'), lecture('Lecture 2')], [lecture('Recitation 1')], true),
    ])[0]
    expect(joined.recitations).toEqual([])
    expect(joined.lectures.map((l) => [l.name, l.kind])).toEqual([
      ['Lecture 1', 'lecture'],
      ['Recitation 1', 'recitation'],
      ['Lecture 2', 'lecture'],
    ])
  })

  it('reads the summary and an https Drive link only', () => {
    const [{ lectures }] = libraryOf([
      course('C', [
        lecture('Lecture 1', {
          ...SUMMARY,
          'drive_url.txt': { exists: true, size: 1, mtime: 1, url: 'https://drive.google.com/x' },
        }),
        lecture('Lecture 2', {
          'drive_url.txt': { exists: true, size: 1, mtime: 1, url: 'javascript:alert(1)' },
        }),
      ]),
    ])
    expect(lectures[0]).toMatchObject({ hasSummary: true, driveUrl: 'https://drive.google.com/x' })
    expect(lectures[1]).toMatchObject({ hasSummary: false, driveUrl: null })
  })

  it('reads the summary.md version, null while there is none', () => {
    const [{ lectures }] = libraryOf([
      course('C', [
        lecture('Lecture 1', { 'summary.md': { exists: true, size: 9, mtime: 3 } }),
        lecture('Lecture 2'),
      ]),
    ])
    expect(lectures.map((l) => l.text)).toEqual([{ size: 9, mtime: 3 }, null])
  })

  it('reads the summary PDF’s size and mtime, null while it is missing', () => {
    const [{ lectures }] = libraryOf([
      course('C', [
        lecture('Lecture 1', { 'summary.pdf': { exists: true, size: 2048, mtime: 7 } }),
        lecture('Lecture 2', { 'summary.pdf': { exists: false, size: null, mtime: null } }),
        lecture('Lecture 3'),
      ]),
    ])
    expect(lectures.map((l) => l.pdf)).toEqual([{ size: 2048, mtime: 7 }, null, null])
  })
})

describe('lecturePath', () => {
  const base: LibraryLecture = {
    course: 'מבני נתונים',
    name: 'הרצאה 3',
    kind: 'lecture',
    hasSummary: true,
    pdf: null,
    text: null,
    driveUrl: null,
  }

  it('encodes the names and adds the kind for a recitation', () => {
    expect(lecturePath({ ...base, name: 'a/b' }, 'summary')).toBe(
      `/database/courses/${encodeURIComponent('מבני נתונים')}/lectures/a%2Fb/summary`,
    )
    expect(pdfPath({ ...base, kind: 'recitation' })).toMatch(
      /\/files\/summary\.pdf\?kind=recitation$/,
    )
  })
})

describe('groupByCourse', () => {
  it('groups lectures under their course, in the tree’s order', () => {
    const one = (course: string, name: string, kind: LibraryLecture['kind'] = 'lecture') =>
      ({ course, name, kind }) as LibraryLecture
    const [a, b, ...rest] = groupByCourse([
      one('Course 10', 'Lecture 1'),
      one('Course 2', 'Lecture 9'),
      one('Course 2', 'Recitation 1', 'recitation'),
      one('Course 2', 'Lecture 10'),
    ])
    expect(rest).toEqual([])
    expect([a.name, b.name]).toEqual(['Course 2', 'Course 10'])
    expect(a.lectures.map((l) => l.name)).toEqual(['Lecture 9', 'Lecture 10'])
    expect(a.recitations.map((l) => l.name)).toEqual(['Recitation 1'])
  })
})
