import { describe, it, expect } from 'vitest'
import type { RunError, Course, FileStatus, InFlightEntry, Lecture, QueueEntry } from '@/types'
import { NO_PROGRESS } from '@/test-progress'
import { inFlightKey } from '@/shared/utils/inFlightKey'
import { serviceErrorText } from '@/shared/i18n/serviceErrors'
import { waitingRetries } from './runnerState'
import { notQueued, notQueuedState, notQueuedTitle, optimisticQueue } from './notQueued'

function files(...present: string[]): FileStatus {
  const names = [
    'video.mp4',
    'audio.mp3',
    'transcript.txt',
    'transcript.partial.txt',
    'summary.md',
    'summary.pdf',
    'drive_url.txt',
  ] as const
  return Object.fromEntries(
    names.map((n) => [n, { exists: present.includes(n), size: null, mtime: null }]),
  ) as FileStatus
}

function lecture(name: string, ...present: string[]): Lecture {
  return {
    name,
    files: files(...present),
    materials: [],
    summaryMaterials: null,
    transcribePartial: null,
    removed: [],
    done: false,
    figuresPending: false,
    sourceAudio: null,
    sourceIsAudio: false,
    progress: NO_PROGRESS,
  }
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
  it('keeps a lecture with a video and no final output', () => {
    const tree = [course('C1', [lecture('L1', 'video.mp4', 'audio.mp3')])]
    expect(notQueued(tree, [], [], false)).toEqual([
      { course: 'C1', lecture: 'L1', kind: 'lecture' },
    ])
  })

  it('keeps an audio-sourced lecture whose audio file was removed', () => {
    const l = { ...lecture('L1', 'audio.mp3'), sourceIsAudio: true }
    expect(notQueued([course('C1', [l])], [], [], false)).toHaveLength(1)
  })

  it('drops a lecture with no video and one already complete', () => {
    const tree = [
      course('C1', [
        lecture('no_video'),
        lecture('done', 'video.mp4', 'summary.pdf'),
        lecture('pending', 'video.mp4'),
      ]),
    ]
    expect(notQueued(tree, [], [], false).map((e) => e.lecture)).toEqual(['pending'])
  })

  it('reads completion against the Drive setting, the way the runner does', () => {
    const tree = [course('C1', [lecture('L1', 'video.mp4', 'summary.pdf')])]
    expect(notQueued(tree, [], [], false)).toEqual([])
    expect(notQueued(tree, [], [], true).map((e) => e.lecture)).toEqual(['L1'])
  })

  it('subtracts the queue and the in-flight entries', () => {
    const tree = [
      course('C1', [
        lecture('queued', 'video.mp4'),
        lecture('running', 'video.mp4'),
        lecture('nobody', 'video.mp4'),
      ]),
    ]
    const result = notQueued(tree, [queued('C1', 'queued')], [running('C1', 'running')], false)
    expect(result.map((e) => e.lecture)).toEqual(['nobody'])
  })

  it('matches on course and kind too, never on the lecture name alone', () => {
    const tree = [
      course('C1', [lecture('L1', 'video.mp4')], [lecture('L1', 'video.mp4')]),
      course('C2', [lecture('L1', 'video.mp4')]),
    ]
    // Only C1's LECTURE L1 is queued; the same-named recitation and C2's L1 still have work left.
    const result = notQueued(tree, [queued('C1', 'L1')], [], false)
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

describe('notQueued with removed files', () => {
  it('still lists an unfinished lecture whose video was removed', () => {
    const stripped: Lecture = { ...lecture('L1', 'summary.pdf'), removed: ['video.mp4'] }
    expect(notQueued([course('C', [stripped])], [], [], true)).toEqual([
      { course: 'C', lecture: 'L1', kind: 'lecture' },
    ])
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
