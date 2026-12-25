import { describe, expect, it } from 'vitest'
import { pdfPath, textPath, type LibraryCourse, type LibraryLecture } from '@/services/library'
import type { PhoneCopies } from '@/services/offline'
import { pdfKey } from '@/services/pdfCache'
import { groupTick, prepareCourses, rowsOf, savedCount, selection } from './prepareChoice'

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
  prepared: new Map(held.map((each) => [textPath(each), null])),
  pdfKeys: new Set(held.map((each) => pdfKey({ ...each, pdf: version }))),
  pdfPaths: new Set(held.map(pdfPath)),
  textKeys: new Set(),
}

const courses = prepareCourses(tree, copies)
const rows = courses.flatMap(rowsOf)
const names = (of: LibraryLecture[]) => of.map((each) => each.name)
const ticks = (...of: LibraryLecture[]) => new Set(of.map(textPath))

describe('prepareCourses', () => {
  it('adds lectures gone from the tree, to their course or to one of their own', () => {
    expect(
      courses.map((course) => [course.name, rowsOf(course).map((row) => row.lecture.name)]),
    ).toEqual([
      ['Algebra', ['L1', 'L2', 'L3', 'L4', 'L5', 'L6']],
      ['Zoology', ['R1']],
    ])
    expect(courses[1].recitations[0].gone).toBe(true)
    expect(rows.map((row) => row.state)).toEqual([
      'none',
      'saved',
      'newer',
      'none',
      'saved',
      'saved',
      'saved',
    ])
    expect(savedCount(rowsOf(courses[0]))).toBe(4)
  })
})

describe('groupTick', () => {
  it('counts only the tickable lectures', () => {
    const own = rowsOf(courses[0])
    expect(groupTick(own, new Set())).toBe('none')
    expect(groupTick(own, ticks(fresh))).toBe('some')
    expect(groupTick(own, ticks(fresh, saved, newer, rendering, lost))).toBe('all')
    expect(groupTick([own[3]], ticks(empty))).toBe('disabled')
  })
})

describe('selection', () => {
  it('splits the ticked ones into what to save and what to remove', () => {
    const got = selection(rows, ticks(fresh, saved, newer, empty, rendering, lost, elsewhere))
    expect(names(got.save)).toEqual(['L1', 'L3'])
    expect(names(got.settled)).toEqual(['L2', 'L5', 'L6', 'R1'])
    expect(names(got.remove)).toEqual(['L2', 'L3', 'L5', 'L6', 'R1'])
  })
})
