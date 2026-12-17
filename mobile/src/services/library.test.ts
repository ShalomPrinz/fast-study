import { describe, expect, it } from 'vitest'
import type { Course, Lecture } from '@/types'
import { figureOf, lecturePath, libraryOf, type LibraryLecture } from './library'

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
  it('sorts courses by name and lectures newest first by their number', () => {
    const [a, b] = libraryOf([
      course('Calculus 2', [lecture('Lecture 2'), lecture('Lecture 10'), lecture('Lecture 9')]),
      course('Algebra', []),
    ])
    expect(a.name).toBe('Algebra')
    expect(b.lectures.map((l) => l.name)).toEqual(['Lecture 10', 'Lecture 9', 'Lecture 2'])
  })

  it('keeps recitations apart unless the course lists them among its lectures', () => {
    const apart = libraryOf([course('C', [lecture('Lecture 1')], [lecture('Recitation 1')])])[0]
    expect(apart.recitations.map((l) => l.kind)).toEqual(['recitation'])

    const joined = libraryOf([
      course('C', [lecture('Lecture 1')], [lecture('Recitation 2')], true),
    ])[0]
    expect(joined.recitations).toEqual([])
    expect(joined.lectures.map((l) => [l.name, l.kind])).toEqual([
      ['Recitation 2', 'recitation'],
      ['Lecture 1', 'lecture'],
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
    expect(lectures[1]).toMatchObject({ hasSummary: true, driveUrl: 'https://drive.google.com/x' })
    expect(lectures[0]).toMatchObject({ hasSummary: false, driveUrl: null })
  })
})

describe('lecturePath', () => {
  const base: LibraryLecture = {
    course: 'מבני נתונים',
    name: 'הרצאה 3',
    kind: 'lecture',
    hasSummary: true,
    driveUrl: null,
  }

  it('encodes the names and adds the kind for a recitation', () => {
    expect(lecturePath({ ...base, name: 'a/b' }, 'summary')).toBe(
      `/database/courses/${encodeURIComponent('מבני נתונים')}/lectures/a%2Fb/summary`,
    )
    expect(lecturePath({ ...base, kind: 'recitation' }, 'figures/fig1.png')).toMatch(
      /\/figures\/fig1\.png\?kind=recitation$/,
    )
  })
})

describe('figureOf', () => {
  it.each([
    ['figures/fig1.png', { name: 'fig1.png', pdf: false }],
    ['./figures/fig12.jpeg', { name: 'fig12.jpeg', pdf: false }],
    ['<figures/fig2.pdf>', { name: 'fig2.pdf', pdf: true }],
    ['slides.pdf#page=3', null],
    ['https://example.com/fig1.png', null],
    ['figures/../secret.png', null],
    ['figures/fig1.PNG', null],
  ])('%s', (src, expected) => {
    expect(figureOf(src)).toEqual(expected)
  })
})
