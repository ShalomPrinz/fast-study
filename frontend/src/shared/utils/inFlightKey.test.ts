import { describe, it, expect } from 'vitest'
import { assignmentFileKey, inFlightKey, parseInFlightKey } from './inFlightKey'

describe('parseInFlightKey', () => {
  it('recovers the course, lecture and kind a key was built from', () => {
    const key = inFlightKey('hb-edit', 'שיעור 1', 'recitation')
    expect(parseInFlightKey(key)).toEqual({
      course: 'hb-edit',
      lecture: 'שיעור 1',
      kind: 'recitation',
    })
  })

  it('round-trips an assignment run, whose name sits in the lecture slot', () => {
    const key = inFlightKey('hb-edit', 'מטלה 2', 'assignment')
    expect(key).toBe('hb-edit||מטלה 2||assignment')
    expect(parseInFlightKey(key)).toEqual({
      course: 'hb-edit',
      lecture: 'מטלה 2',
      kind: 'assignment',
    })
  })

  it('round-trips a merged-PDF run, whose file name sits in the lecture slot', () => {
    const key = inFlightKey('hb-edit', 'סיכום א', 'merged')
    expect(key).toBe('hb-edit||סיכום א||merged')
    expect(parseInFlightKey(key)).toEqual({ course: 'hb-edit', lecture: 'סיכום א', kind: 'merged' })
  })

  it("rejects a key that names no lecture, like the runner's crash", () => {
    expect(parseInFlightKey('runner-crash')).toBeNull()
    expect(parseInFlightKey('a||b||other')).toBeNull()
  })
})

describe('merged_summary key', () => {
  it('round-trips the merge-summary kind', () => {
    const key = inFlightKey('C', 'm', 'merged_summary')
    expect(parseInFlightKey(key)).toEqual({ course: 'C', lecture: 'm', kind: 'merged_summary' })
  })
})

describe('assignment_file key', () => {
  it('round-trips a four-part key with its file', () => {
    const key = assignmentFileKey('C', 'A', 'hw.pdf')
    expect(key).toBe('C||A||assignment_file||hw.pdf')
    expect(parseInFlightKey(key)).toEqual({
      course: 'C',
      lecture: 'A',
      kind: 'assignment_file',
      file: 'hw.pdf',
    })
  })

  it('rejects a four-part key of another kind and a three-part file key', () => {
    expect(parseInFlightKey('C||A||assignment||x')).toBeNull()
    expect(parseInFlightKey('C||A||assignment_file')).toBeNull()
  })
})
