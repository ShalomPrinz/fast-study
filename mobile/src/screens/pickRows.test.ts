import { describe, expect, it } from 'vitest'
import { pdfPath, textPath, type LibraryCourse, type LibraryLecture } from '@/services/library'
import type { PhoneCopies } from '@/services/offline'
import { pdfKey } from '@/services/pdfCache'
import {
  cleanCourses,
  downloadCourses,
  groupTick,
  picked,
  rowsOf,
  type PickCourse,
} from './pickRows'

const version = { size: 1, mtime: 2 }

const lecture = (name: string, extra: Partial<LibraryLecture> = {}): LibraryLecture => ({
  course: 'Algebra',
  name,
  kind: 'lecture',
  hasSummary: false,
  pdf: version,
  text: null,
  driveUrl: null,
  ...extra,
})

const fresh = lecture('L1')
const saved = lecture('L2')
const newer = lecture('L3', { pdf: { size: 9, mtime: 9 } })
const empty = lecture('L4', { pdf: null })
const rendering = lecture('L5', { pdf: null })
const lost = lecture('L6')
const elsewhere = lecture('R1', { course: 'Zoology', kind: 'recitation' })

const tree: LibraryCourse[] = [
  { name: 'Algebra', lectures: [fresh, saved, newer, empty, rendering], recitations: [] },
]

const held = [saved, newer, rendering, lost, elsewhere]
const copies: PhoneCopies = {
  pdfKeys: new Set(held.map((each) => pdfKey({ ...each, pdf: version }))),
  pdfPaths: new Set(held.map(pdfPath)),
  textKeys: new Set(),
  textVersions: new Map(),
}

const courses = downloadCourses(tree, copies)
const rows = courses.flatMap(rowsOf)
const ticks = (...of: LibraryLecture[]) => new Set(of.map(textPath))
const shape = (of: PickCourse[]) =>
  of.map((course) => [
    course.name,
    ...rowsOf(course).map((row) => `${row.lecture.name} ${row.state}`),
  ])

describe('downloadCourses', () => {
  it('lists what is saved or can be downloaded, and nothing else', () => {
    expect(shape(courses)).toEqual([['Algebra', 'L1 open', 'L2 saved', 'L3 newer', 'L5 saved']])
    const none = { name: 'Botany', lectures: [empty], recitations: [] }
    expect(downloadCourses([none], copies)).toEqual([])
  })
})

describe('cleanCourses', () => {
  it('lists everything the phone holds, also what the computer no longer lists', () => {
    const textOnly = lecture('L9', { course: 'Zoology' })
    const all = cleanCourses({ ...copies, textKeys: new Set([textPath(textOnly)]) })
    expect(shape(all)).toEqual([
      ['Algebra', 'L2 open', 'L3 open', 'L5 open', 'L6 open'],
      ['Zoology', 'L9 open', 'R1 open'],
    ])
  })
})

describe('groupTick', () => {
  it('counts only the lectures that can be picked', () => {
    expect(groupTick(rows, new Set())).toBe('none')
    expect(groupTick(rows, ticks(fresh))).toBe('some')
    expect(groupTick(rows, ticks(fresh, newer))).toBe('all')
    expect(groupTick([rows[1]], ticks(saved))).toBe('saved')
  })
})

describe('picked', () => {
  it('leaves out a ticked lecture saved since', () => {
    const got = picked(rows, ticks(fresh, saved, newer, lost))
    expect(got.map((each) => each.name)).toEqual(['L1', 'L3'])
  })
})
