import { describe, it, expect } from 'vitest'
import type { InFlightEntry, Kind, QueueEntry } from '@/types'
import type { DownloadJob } from '@/services/downloadServer'
import {
  isAssignmentRenameLocked,
  isCourseRenameLocked,
  isLectureRenameLocked,
  isLectureRunning,
} from './renameLock'

const queued = (course: string, lecture: string, kind: Kind = 'lecture'): QueueEntry => ({
  course,
  lecture,
  kind,
  depth: 'full',
})

const running = (course: string, lecture: string, kind: Kind = 'lecture'): InFlightEntry => ({
  course,
  lecture,
  kind,
  step: 'transcribe',
  startedAt: '2026-01-01T00:00:00Z',
})

describe('isLectureRenameLocked', () => {
  it('locks a running lecture', () => {
    const status = { inFlight: [running('c', 'L1')], queue: [], overviewRunning: [] }
    expect(isLectureRenameLocked(status, 'c', 'L1', 'lecture')).toBe(true)
  })

  it('matches the name ignoring case and surrounding spaces, but not the kind', () => {
    const status = { inFlight: [running('c', 'R1', 'recitation')], queue: [], overviewRunning: [] }
    expect(isLectureRenameLocked(status, 'c', ' r1 ', 'recitation')).toBe(true)
    expect(isLectureRenameLocked(status, 'c', 'r1', 'lecture')).toBe(false)
  })

  it('locks a queued lecture', () => {
    const status = { inFlight: [], queue: [queued('c', 'L1')], overviewRunning: [] }
    expect(isLectureRenameLocked(status, 'c', 'L1', 'lecture')).toBe(true)
  })

  it('leaves idle siblings, other kinds and other courses unlocked', () => {
    const status = {
      inFlight: [running('c', 'L1')],
      queue: [queued('c', 'L2')],
      overviewRunning: [],
    }
    expect(isLectureRenameLocked(status, 'c', 'L3', 'lecture')).toBe(false)
    expect(isLectureRenameLocked(status, 'c', 'L1', 'recitation')).toBe(false)
    expect(isLectureRenameLocked(status, 'd', 'L1', 'lecture')).toBe(false)
  })

  it('is unlocked before the first status arrives', () => {
    expect(isLectureRenameLocked(null, 'c', 'L1', 'lecture')).toBe(false)
  })
})

describe('isCourseRenameLocked', () => {
  it('locks a course with a running or queued lecture or recitation', () => {
    expect(
      isCourseRenameLocked({ inFlight: [running('c', 'L1')], queue: [], overviewRunning: [] }, 'c'),
    ).toBe(true)
    expect(
      isCourseRenameLocked(
        { inFlight: [], queue: [queued('c', 'R1', 'recitation')], overviewRunning: [] },
        'c',
      ),
    ).toBe(true)
  })

  it('leaves a course unlocked when only another course runs', () => {
    const status = {
      inFlight: [running('d', 'L1')],
      queue: [queued('d', 'L2')],
      overviewRunning: ['d'],
    }
    expect(isCourseRenameLocked(status, 'c')).toBe(false)
    expect(isCourseRenameLocked(null, 'c')).toBe(false)
  })

  it('locks a course whose overview is generating, with no lecture running', () => {
    const status = { inFlight: [], queue: [], overviewRunning: ['c'] }
    expect(isCourseRenameLocked(status, 'c')).toBe(true)
  })

  it("leaves a lecture unlocked by its course's overview generation", () => {
    const status = { inFlight: [], queue: [], overviewRunning: ['c'] }
    expect(isLectureRenameLocked(status, 'c', 'L1', 'lecture')).toBe(false)
  })
})

describe('isLectureRunning', () => {
  it('is true for a running lecture, false for a queued one', () => {
    const status = {
      inFlight: [running('c', 'L1')],
      queue: [queued('c', 'L2')],
      overviewRunning: [],
    }
    expect(isLectureRunning(status, 'c', 'L1', 'lecture')).toBe(true)
    expect(isLectureRunning(status, 'c', 'L2', 'lecture')).toBe(false)
    expect(isLectureRunning(null, 'c', 'L1', 'lecture')).toBe(false)
  })
})

describe('isAssignmentRenameLocked', () => {
  const job = (over: Partial<DownloadJob>) =>
    ({
      course: 'c',
      lecture: 'HW',
      media: 'assignment',
      status: 'running',
      ...over,
    }) as DownloadJob
  const idle = { inFlight: [], queue: [], overviewRunning: [] }

  it('locks on a guide run and on a file extraction', () => {
    const guide = { ...idle, inFlight: [running('c', 'HW', 'assignment' as Kind)] }
    expect(isAssignmentRenameLocked(guide, [], 'c', 'HW')).toBe(true)
    const file = {
      ...idle,
      inFlight: [{ ...running('c', 'HW'), kind: 'assignment_file' as const }],
    }
    expect(isAssignmentRenameLocked(file, [], 'c', 'HW')).toBe(true)
  })

  it('locks on a queued or running download into it, not a finished or other one', () => {
    expect(isAssignmentRenameLocked(idle, [job({ status: 'queued' })], 'c', 'HW')).toBe(true)
    expect(isAssignmentRenameLocked(idle, [job({})], 'c', 'HW')).toBe(true)
    expect(isAssignmentRenameLocked(idle, [job({ status: 'done' })], 'c', 'HW')).toBe(false)
    expect(isAssignmentRenameLocked(idle, [job({ lecture: 'X' })], 'c', 'HW')).toBe(false)
    expect(isAssignmentRenameLocked(idle, [job({ media: null })], 'c', 'HW')).toBe(false)
  })

  it('ignores another course and a lecture of the same name', () => {
    const other = { ...idle, inFlight: [running('d', 'HW', 'assignment' as Kind)] }
    expect(isAssignmentRenameLocked(other, [], 'c', 'HW')).toBe(false)
    const lecture = { ...idle, inFlight: [running('c', 'HW')] }
    expect(isAssignmentRenameLocked(lecture, [], 'c', 'HW')).toBe(false)
    expect(isAssignmentRenameLocked(null, [], 'c', 'HW')).toBe(false)
  })
})
