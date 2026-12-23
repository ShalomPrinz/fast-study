import { describe, it, expect } from 'vitest'
import type { RunError, Course, InFlightEntry, Lecture, QueueEntry } from '@/types'
import { NO_PROGRESS } from '@/test-progress'
import { inFlightKey } from '@/shared/utils/inFlightKey'
import { serviceErrorText } from '@/shared/i18n/serviceErrors'
import { waitingRetries } from './runnerState'
import { notQueued, notQueuedState, notQueuedTitle, optimisticQueue } from './notQueued'

function lecture(name: string, pending = true): Lecture {
  return { name, progress: { ...NO_PROGRESS, pending } } as Lecture
}

function course(name: string, lectures: Lecture[], recitations: Lecture[] = []): Course {
  return {
    name,
    source_url: null,
    lectures_only: false,
    lectures,
    recitations,
    assignments: [],
    skipped: [],
  }
}

const queued = (c: string, l: string): QueueEntry => ({
  course: c,
  lecture: l,
  kind: 'lecture',
  depth: 'full',
})

const running = (c: string, l: string): InFlightEntry => ({
  course: c,
  lecture: l,
  kind: 'lecture',
  step: 'transcribe',
  startedAt: '2026-01-01T00:00:00Z',
})

describe('notQueued', () => {
  it('keeps the lectures the backend calls pending', () => {
    const tree = [course('C1', [lecture('done', false), lecture('L1')])]
    expect(notQueued(tree, [], [])).toEqual([{ course: 'C1', lecture: 'L1', kind: 'lecture' }])
  })

  it('subtracts the queue and the in-flight entries', () => {
    const tree = [course('C1', [lecture('queued'), lecture('running'), lecture('nobody')])]
    const result = notQueued(tree, [queued('C1', 'queued')], [running('C1', 'running')])
    expect(result.map((e) => e.lecture)).toEqual(['nobody'])
  })

  it('matches on course and kind too, never on the lecture name alone', () => {
    const tree = [course('C1', [lecture('L1')], [lecture('L1')]), course('C2', [lecture('L1')])]
    // Only C1's LECTURE L1 is queued; the same-named recitation and C2's L1 still have work left.
    const result = notQueued(tree, [queued('C1', 'L1')], [])
    expect(result).toEqual([
      { course: 'C1', lecture: 'L1', kind: 'recitation' },
      { course: 'C2', lecture: 'L1', kind: 'lecture' },
    ])
  })
})

describe('notQueuedState', () => {
  const item = { course: 'C1', lecture: 'L1', kind: 'lecture' as const }
  const err = (code: string) => ({ [inFlightKey('C1', 'L1', 'lecture')]: { code } as RunError })

  it('is pending without an error, failed with one, quota on a provider limit', () => {
    expect(notQueuedState({}, item)).toBe('pending')
    expect(notQueuedState(err('ffmpeg_failed'), item)).toBe('failed')
    expect(notQueuedState(err('gemini_quota_blocked'), item)).toBe('quota')
    expect(notQueuedState(err('groq_rate_limited'), item)).toBe('quota')
    expect(notQueuedState(err('groq_rate_limit_blocked'), item)).toBe('quota')
  })
})

describe('notQueuedTitle', () => {
  const item = { course: 'C1', lecture: 'L1', kind: 'lecture' as const }

  it("carries the lecture's last error text, and nothing without one", () => {
    const error: RunError = {
      step: 'audio.mp3',
      message: 'ffmpeg exploded',
      code: 'audio_extraction_failed',
      params: { detail: 'boom' },
      provider: null,
      blocked: false,
      retry: null,
    }
    const errors = { [inFlightKey('C1', 'L1', 'lecture')]: error }
    expect(notQueuedTitle(errors, item)).toBe(serviceErrorText(error))
    expect(notQueuedTitle(errors, item)).toContain('boom')
    expect(notQueuedTitle({}, item)).toBeUndefined()
  })

  it('carries the error text for a lecture waiting on an auto retry', () => {
    const error: RunError = {
      step: 'summary.md',
      message: 'rate limited',
      code: 'gemini_rate_limited',
      params: { detail: 'slow down' },
      provider: 'gemini',
      blocked: false,
      retry: { at: '2030-01-01T00:00:00Z', attempt: 1 } as RunError['retry'],
    }
    const errors = { [inFlightKey('C1', 'L1', 'lecture')]: error }
    const [w] = waitingRetries(errors)
    expect(notQueuedTitle(errors, w)).toBe(serviceErrorText(error))
  })
})

describe('optimisticQueue', () => {
  it('turns not-queued rows into full-depth queue entries in order', () => {
    expect(
      optimisticQueue([
        { course: 'C', lecture: 'L1', kind: 'lecture' },
        { course: 'C', lecture: 'R1', kind: 'recitation' },
      ]),
    ).toEqual([
      { course: 'C', lecture: 'L1', kind: 'lecture', depth: 'full' },
      { course: 'C', lecture: 'R1', kind: 'recitation', depth: 'full' },
    ])
  })
})
