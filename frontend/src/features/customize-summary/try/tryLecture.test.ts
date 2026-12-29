import { describe, expect, it } from 'vitest'
import type { Course, Lecture, RunError, Stage } from '@/types'
import { NO_PROGRESS } from '@/test-progress'
import { pickLecture, replaceState, tryOptions } from './tryLecture'

const lecture = (name: string, ready: boolean): Lecture =>
  ({
    name,
    progress: { ...NO_PROGRESS, stages: [{ step: 'summarize', ready } as Stage] },
  }) as Lecture
const course = (name: string, lectures: Lecture[], recitations: Lecture[] = []): Course =>
  ({ name, lectures, recitations, assignments: [], lectures_only: false }) as unknown as Course

const COURSES = [
  course('Algebra', [lecture('L1', false)]),
  course('Logic', [lecture('L1', false), lecture('L2', true)], [lecture('R1', true)]),
  course('Sets', [lecture('L1', true)]),
]

it('tryOptions lists what has something to summarize, recitations after lectures', () => {
  expect(tryOptions(COURSES[1]).map((l) => [l.kind, l.name])).toEqual([
    ['lecture', 'L2'],
    ['recitation', 'R1'],
  ])
})

describe('pickLecture', () => {
  const recitation = { course: 'Logic', lecture: 'R1', kind: 'recitation' as const }
  const notReady = { course: 'Logic', lecture: 'L1', kind: 'lecture' as const }

  it('takes the first wanted one that can be tried', () => {
    expect(pickLecture(COURSES, null, [null, notReady, recitation])).toEqual(recitation)
  })
  it('falls to the first of the scope', () => {
    expect(pickLecture(COURSES, null, [notReady])).toMatchObject({ course: 'Logic', lecture: 'L2' })
    expect(pickLecture(COURSES, 'Sets', [recitation])).toMatchObject({ course: 'Sets' })
  })
  it('is null when nothing there can be tried', () => {
    expect(pickLecture(COURSES, 'Algebra', [recitation])).toBeNull()
  })
})

describe('replaceState', () => {
  const failed = { step: 'summarize' } as RunError

  it('is stored once the test is gone and is the summary, and failed once the lecture says so', () => {
    expect(replaceState(true, 'done', null, false)).toBe('storing')
    expect(replaceState(true, 'none', null, true)).toBe('stored')
    expect(replaceState(true, 'done', failed, false)).toBe('failed')
  })
  it('claims nothing when the test went without becoming the summary', () => {
    expect(replaceState(true, 'none', null, false)).toBe('idle')
    expect(replaceState(true, 'none', failed, false)).toBe('idle')
  })
  it("ignores the lecture's error when no replace started, or another step's", () => {
    expect(replaceState(false, 'done', failed, false)).toBe('idle')
    expect(replaceState(true, 'done', { step: 'pdf' } as RunError, false)).toBe('storing')
  })
})
