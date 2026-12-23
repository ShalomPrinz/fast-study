import { describe, it, expect } from 'vitest'
import type { Course, FileInfo, FileStatus, Lecture } from '@/types'
import { NO_PROGRESS } from '@/test-progress'
import type { DownloadJob, RunTarget, SectionRun } from '@/services/downloadServer'
import { groupJobsByRef } from '@/shared/contexts/DownloadJobsContext'
import type { Item } from '@/services/autoDownloader'
import {
  bulkGate,
  bulkRunState,
  captchaTimeoutCount,
  upstreamErrorCount,
  collidingNames,
  demoteClashingUnsupported,
  hasRunningJob,
  anyRunBusy,
  runBusy,
  notStartedCount,
  runningCount,
  summarize,
  targetDisposition,
  targetOf,
  targetStatus,
  unverifiedCount,
} from './runStatus'

const EMPTY: FileInfo = { exists: false, size: null, mtime: null }
const PRESENT: FileInfo = { exists: true, size: 10, mtime: 1 }

function node(name: string, video = false, videoSource?: string): Lecture {
  const files = {
    'video.mp4': video ? PRESENT : EMPTY,
    'audio.mp3': EMPTY,
    'transcript.txt': EMPTY,
    'transcript.partial.txt': EMPTY,
    'summary.md': EMPTY,
    'summary.pdf': EMPTY,
    'drive_url.txt': EMPTY,
  } satisfies FileStatus
  return {
    name,
    files,
    materials: [],
    summaryMaterials: null,
    transcribePartial: null,
    removed: [],
    done: false,
    figuresPending: false,
    sourceAudio: null,
    sourceIsAudio: false,
    progress: { ...NO_PROGRESS, hasSource: video },
    ...(videoSource ? { videoSource } : {}),
  }
}

function tree(lectures: Lecture[]): Course[] {
  return [
    {
      name: 'Algebra',
      source_url: null,
      lectures_only: false,
      lectures,
      recitations: [],
      assignments: [],
      skipped: [],
    },
  ]
}

function job(over: Partial<DownloadJob> & Pick<DownloadJob, 'id'>): DownloadJob {
  return {
    status: 'running',
    course: 'Algebra',
    lecture: 'Lecture 1',
    kind: 'lecture',
    media: null,
    tool: null,
    operation: null,
    ref: 'r1',
    expectedBytes: null,
    startedAt: null,
    stalled: false,
    source: 'other',
    message: null,
    ...over,
  }
}

function target(over: Partial<RunTarget> = {}): RunTarget {
  return {
    ref: 'r1',
    name: 'Lecture 1',
    kind: 'lecture',
    media: 'video',
    disposition: 'queued',
    ...over,
  }
}

const NO_JOBS = groupJobsByRef([])
const status = (t: RunTarget, courses: Course[], jobs = NO_JOBS) =>
  targetStatus(t, courses, 'Algebra', jobs)

describe('targetStatus', () => {
  it('is downloaded once the row landed in the course tree', () => {
    expect(status(target(), tree([node('Lecture 1', true)]))).toBe('downloaded')
  })

  it('is downloaded when a zoom share split into siblings instead of the queued name', () => {
    const courses = tree([node('Lecture 1.1', true), node('Lecture 1.2', true)])
    expect(status(target(), courses)).toBe('downloaded')
  })

  it('is failed when the ref holds an error job and nothing landed', () => {
    const jobs = groupJobsByRef([job({ id: 'a', status: 'error' })])
    expect(status(target(), tree([]), jobs)).toBe('failed')
  })

  it('is cancelled, not failed, when the ref holds a cancelled job and nothing landed', () => {
    const jobs = groupJobsByRef([job({ id: 'a', status: 'cancelled' })])
    expect(status(target(), tree([]), jobs)).toBe('cancelled')
    expect(status(target(), tree([node('Lecture 1', true)]), jobs)).toBe('downloaded')
  })

  it('is in flight while no job is visible yet — the window right after the POST', () => {
    expect(status(target(), tree([]))).toBe('in-flight')
  })

  it('is in flight while the job runs, and on a done job whose tree entry has not arrived', () => {
    const running = groupJobsByRef([job({ id: 'a' })])
    expect(status(target(), tree([]), running)).toBe('in-flight')
    const done = groupJobsByRef([job({ id: 'a', status: 'done' })])
    expect(status(target(), tree([]), done)).toBe('in-flight')
  })

  it('stays in flight while a zoom share still runs clip 2, though clip 1 landed', () => {
    const courses = tree([node('Lecture 1.1', true)])
    const jobs = groupJobsByRef([
      job({ id: 'a', lecture: 'Lecture 1.1', status: 'done' }),
      job({ id: 'b', lecture: 'Lecture 1.2' }),
    ])
    expect(status(target(), courses, jobs)).toBe('in-flight')
  })

  it('ignores split siblings left by an earlier run that hold no video', () => {
    const courses = tree([node('Lecture 1.1'), node('Lecture 1.2')])
    expect(status(target(), courses)).toBe('in-flight')
  })

  it("ignores an error job left under the ref by the row's previous name", () => {
    const jobs = groupJobsByRef([job({ id: 'a', lecture: 'Old name', status: 'error' })])
    expect(status(target(), tree([]), jobs)).toBe('in-flight')
  })

  it('lets the tree win over an error job left by an earlier attempt', () => {
    const jobs = groupJobsByRef([job({ id: 'a', status: 'error' })])
    expect(status(target(), tree([node('Lecture 1', true)]), jobs)).toBe('downloaded')
  })

  it('passes each recorded disposition through, whatever the tree and the jobs say', () => {
    const courses = tree([node('Lecture 1', true)])
    const jobs = groupJobsByRef([job({ id: 'a', status: 'error' })])
    expect(status(target({ disposition: 'skipped' }), courses, jobs)).toBe('already-there')
    expect(
      status(target({ disposition: 'unsupported', media: 'unsupported' }), courses, jobs),
    ).toBe('unsupported')
    expect(status(target({ disposition: 'queue-failed' }), courses, jobs)).toBe('failed')
  })

  it('leaves a row the queue has not reached pending, not in flight', () => {
    const jobs = groupJobsByRef([job({ id: 'a', status: 'error' })])
    expect(status(target({ disposition: 'pending' }), tree([]), jobs)).toBe('pending')
  })

  it("ignores another course's jobs under the same ref", () => {
    const jobs = groupJobsByRef([job({ id: 'a', course: 'Logic', status: 'error' })])
    expect(status(target(), tree([]), jobs)).toBe('in-flight')
  })

  it('never claims an unprobed unknown row landed', () => {
    expect(status(target({ media: 'unknown' }), tree([node('Lecture 1', true)]))).toBe('in-flight')
  })
})

describe('runningCount', () => {
  it('counts only rows with a job actually running', () => {
    const targets = [target(), target({ ref: 'r2', name: 'Lecture 2' })]
    const jobs = groupJobsByRef([
      job({ id: 'a', status: 'running' }),
      job({ id: 'b', ref: 'r2', lecture: 'Lecture 2', status: 'done' }),
    ])
    expect(runningCount(targets, 'Algebra', jobs)).toBe(1)
  })

  it('counts a row with no evidence nowhere — that is the fallback that used to wedge', () => {
    expect(runningCount([target()], 'Algebra', NO_JOBS)).toBe(0)
  })

  it('counts a split row once, however many of its clips are running', () => {
    const jobs = groupJobsByRef([
      job({ id: 'a', lecture: 'Lecture 1.1' }),
      job({ id: 'b', lecture: 'Lecture 1.2' }),
    ])
    expect(runningCount([target()], 'Algebra', jobs)).toBe(1)
  })
})

describe('collidingNames', () => {
  it('names a lecture two about-to-download rows share', () => {
    const targets = [
      target({ ref: 'r1', name: 'Lecture 50', disposition: 'pending' }),
      target({ ref: 'r2', name: 'Lecture 50', disposition: 'pending', media: 'unknown' }),
      target({ ref: 'r3', name: 'Lecture 3', disposition: 'pending' }),
    ]
    expect(collidingNames(targets)).toEqual(['Lecture 50'])
  })

  it('names a lecture an audio and a video row share, as two sources race into one lecture', () => {
    const targets = [
      target({ ref: 'r1', name: 'Lecture 7', disposition: 'pending' }),
      target({ ref: 'r2', name: 'Lecture 7', disposition: 'pending', media: 'audio' }),
    ]
    expect(collidingNames(targets)).toEqual(['Lecture 7'])
  })

  it('lets the same name through across kinds, for materials, and for rows the run skips', () => {
    const targets = [
      target({ ref: 'r1', disposition: 'pending' }),
      target({ ref: 'r2', disposition: 'pending', kind: 'recitation' }),
      target({ ref: 'r3', disposition: 'pending', media: 'material' }),
      target({ ref: 'r4', disposition: 'skipped' }),
      target({ ref: 'r5', disposition: 'unsupported', media: 'unsupported' }),
    ]
    expect(collidingNames(targets)).toEqual([])
  })
})

describe('demoteClashingUnsupported', () => {
  it('sends a dead row back to unsupported when a pending video shares its name, leaving the good one', () => {
    const out = demoteClashingUnsupported([
      target({ ref: 'r1', name: 'Lecture 7', disposition: 'pending', media: 'unsupported' }),
      target({ ref: 'r2', name: 'Lecture 7', disposition: 'pending' }),
    ])
    expect(out.map((t) => t.disposition)).toEqual(['unsupported', 'pending'])
    expect(collidingNames(out)).toEqual([])
  })

  it('keeps a lone unsupported row pending, and still refuses a clash between live rows', () => {
    const lone = demoteClashingUnsupported([
      target({ ref: 'r1', name: 'Lecture 7', disposition: 'pending', media: 'unsupported' }),
      target({ ref: 'r2', name: 'Lecture 7', kind: 'recitation', disposition: 'pending' }),
      target({ ref: 'r3', name: 'Lecture 7', disposition: 'skipped' }),
      target({ ref: 'r4', name: 'Lecture 7', disposition: 'pending', media: 'material' }),
    ])
    expect(lone[0].disposition).toBe('pending')
    const live = demoteClashingUnsupported([
      target({ ref: 'r1', name: 'Lecture 8', disposition: 'pending' }),
      target({ ref: 'r2', name: 'Lecture 8', disposition: 'pending', media: 'unknown' }),
    ])
    expect(collidingNames(live)).toEqual(['Lecture 8'])
  })
})

describe('hasRunningJob', () => {
  it('is true for a running or queued job on the ref', () => {
    expect(hasRunningJob(groupJobsByRef([job({ id: 'a' })]), 'Algebra', 'r1')).toBe(true)
    expect(
      hasRunningJob(groupJobsByRef([job({ id: 'a', status: 'queued' })]), 'Algebra', 'r1'),
    ).toBe(true)
  })

  it('is false for settled jobs, another ref or another course', () => {
    const jobs = groupJobsByRef([
      job({ id: 'a', status: 'done' }),
      job({ id: 'b', status: 'error' }),
      job({ id: 'c', ref: 'r2' }),
      job({ id: 'd', course: 'Logic' }),
    ])
    expect(hasRunningJob(jobs, 'Algebra', 'r1')).toBe(false)
  })
})

describe('runningCount scope', () => {
  it("counts no row running on another course's job", () => {
    const jobs = groupJobsByRef([job({ id: 'a', course: 'Logic' })])
    expect(runningCount([target()], 'Algebra', jobs)).toBe(0)
  })
})

describe('unverifiedCount', () => {
  const count = (targets: RunTarget[], courses: Course[], jobs = NO_JOBS) =>
    unverifiedCount(targets, courses, 'Algebra', jobs)

  it('counts a queued row with no job left and nothing in the tree', () => {
    expect(count([target()], tree([]))).toBe(1)
  })

  it('does not count a row the tree holds, under either split name', () => {
    expect(count([target()], tree([node('Lecture 1', true)]))).toBe(0)
    expect(count([target()], tree([node('Lecture 1.2', true)]))).toBe(0)
  })

  it('does not count a row that still has a job — that one is genuinely in flight', () => {
    const jobs = groupJobsByRef([job({ id: 'a' })])
    expect(count([target()], tree([]), jobs)).toBe(0)
  })

  it('does not count a row whose failure is on record', () => {
    const jobs = groupJobsByRef([job({ id: 'a', status: 'error' })])
    expect(count([target()], tree([]), jobs)).toBe(0)
  })

  it('only queued rows can go unaccounted for; the queue never reached the rest', () => {
    const targets = [
      target({ ref: 'r1', disposition: 'pending' }),
      target({ ref: 'r2', name: 'Lecture 2', disposition: 'skipped' }),
      target({ ref: 'r3', name: 'Lecture 3', disposition: 'queue-failed' }),
      target({ ref: 'r4', name: 'Lecture 4', disposition: 'unsupported' }),
    ]
    expect(count(targets, tree([]))).toBe(0)
  })
})

describe('notStartedCount', () => {
  it('counts the rows a run that stopped early never reached', () => {
    const targets = [
      target({ ref: 'r1' }),
      target({ ref: 'r2', name: 'Lecture 2', disposition: 'pending' }),
      target({ ref: 'r3', name: 'Lecture 3', disposition: 'pending' }),
    ]
    expect(notStartedCount(targets)).toBe(2)
  })

  it('counts nothing for a run that walked its whole queue', () => {
    const targets = [
      target({ ref: 'r1', disposition: 'skipped' }),
      target({ ref: 'r2', name: 'Lecture 2', disposition: 'unsupported' }),
      target({ ref: 'r3', name: 'Lecture 3', disposition: 'queue-failed' }),
    ]
    expect(notStartedCount(targets)).toBe(0)
  })
})

describe('summarize', () => {
  it('counts a queued row as downloaded only once the tree holds it', () => {
    const targets = [target(), target({ ref: 'r2', name: 'Lecture 2' })]
    const jobs = groupJobsByRef([
      job({ id: 'a', ref: 'r2', lecture: 'Lecture 2', status: 'error' }),
    ])
    expect(summarize(targets, tree([node('Lecture 1', true)]), 'Algebra', jobs)).toBe(
      '1 downloaded, 1 failed',
    )
  })

  it('counts a cancelled row apart from the failed ones', () => {
    const targets = [target(), target({ ref: 'r2', name: 'Lecture 2' })]
    const jobs = groupJobsByRef([
      job({ id: 'a', status: 'cancelled' }),
      job({ id: 'b', ref: 'r2', lecture: 'Lecture 2', status: 'error' }),
    ])
    expect(summarize(targets, tree([]), 'Algebra', jobs)).toBe(
      '0 downloaded, 1 failed, 1 cancelled',
    )
  })

  it('omits every zero part and keeps the recorded ones', () => {
    const targets = [
      target({ ref: 'r1', disposition: 'skipped' }),
      target({ ref: 'r2', disposition: 'skipped' }),
      target({ ref: 'r3', disposition: 'unsupported', media: 'unsupported' }),
    ]
    expect(summarize(targets, tree([]), 'Algebra', NO_JOBS)).toBe(
      '0 downloaded, 1 unsupported, 2 skipped',
    )
  })

  it('counts a skip as already there only when its resource is stored', () => {
    const targets = [
      target({ ref: 'r1', name: 'Lecture 1', disposition: 'skipped' }),
      target({ ref: 'r2', name: 'Lecture 2', disposition: 'skipped' }),
    ]
    const courses = tree([node('Lecture 1', true, 'r1'), node('Lecture 2', true, 'x')])
    expect(status(targets[0], courses, NO_JOBS)).toBe('already-there')
    expect(status(targets[1], courses, NO_JOBS)).toBe('skipped')
    expect(summarize(targets, courses, 'Algebra', NO_JOBS)).toBe(
      '0 downloaded, 1 already there, 1 skipped',
    )
  })

  it('counts an unprobed row skipped over a stored video as skipped', () => {
    const t = target({ ref: 'r2', name: 'Lecture 1', media: 'unknown', disposition: 'skipped' })
    const courses = tree([node('Lecture 1', true, 'x')])
    expect(status(t, courses, NO_JOBS)).toBe('skipped')
    expect(summarize([t], courses, 'Algebra', NO_JOBS)).toBe('0 downloaded, 1 skipped')
  })

  it('counts a pipeline-locked skip with nothing stored as skipped', () => {
    const t = target({ disposition: 'skipped' })
    expect(status(t, tree([node('Lecture 1')]), NO_JOBS)).toBe('skipped')
  })

  it('counts in-flight rows nowhere — the header shows them as their own state', () => {
    expect(summarize([target()], tree([]), 'Algebra', NO_JOBS)).toBe('0 downloaded')
  })

  it('counts the queue tail nowhere either, so a cancelled run reports only what it did', () => {
    const targets = [
      target({ disposition: 'skipped' }),
      target({ ref: 'r2', name: 'Lecture 2', disposition: 'pending' }),
      target({ ref: 'r3', name: 'Lecture 3', disposition: 'pending' }),
    ]
    expect(summarize(targets, tree([]), 'Algebra', NO_JOBS)).toBe('0 downloaded, 1 skipped')
  })
})

function run(over: Partial<SectionRun> = {}): SectionRun {
  return {
    id: 'run1',
    sectionId: 'Algebra:video:Week 1',
    scope: 'section',
    course: 'Algebra',
    targets: [target()],
    at: 1,
    total: 1,
    status: 'done',
    paused: null,
    ...over,
  }
}

describe('runBusy', () => {
  it('holds while the queue walks or waits at a passcode gate', () => {
    expect(runBusy(run({ status: 'running' }), 'Algebra', NO_JOBS)).toBe(true)
    expect(runBusy(run({ status: 'paused' }), 'Algebra', NO_JOBS)).toBe(true)
  })

  it('holds past the queue while a download it started is running', () => {
    const jobs = groupJobsByRef([job({ id: 'a' })])
    expect(runBusy(run(), 'Algebra', jobs)).toBe(true)
  })

  it('frees once the queue stopped and nothing it started is running', () => {
    const jobs = groupJobsByRef([job({ id: 'a', status: 'done' })])
    expect(runBusy(run(), 'Algebra', jobs)).toBe(false)
    expect(runBusy(run({ status: 'cancelled' }), 'Algebra', NO_JOBS)).toBe(false)
  })
})

describe('anyRunBusy', () => {
  it('is busy when any run, such as the course run, still holds its rows', () => {
    expect(anyRunBusy([null, run({ status: 'running' })], 'Algebra', NO_JOBS)).toBe(true)
    expect(anyRunBusy([run({ status: 'paused' })], 'Algebra', NO_JOBS)).toBe(true)
  })

  it('is free with no run or only finished ones', () => {
    expect(anyRunBusy([], 'Algebra', NO_JOBS)).toBe(false)
    expect(anyRunBusy([null, run({ status: 'cancelled' })], 'Algebra', NO_JOBS)).toBe(false)
  })
})

describe('bulkRunState', () => {
  it('reads idle with no run', () => {
    expect(bulkRunState(null, tree([]), 'Algebra', NO_JOBS)).toEqual({
      queueing: false,
      active: 0,
      busy: false,
      stalled: 0,
      notStarted: 0,
      captchaTimedOut: 0,
      upstreamFailed: 0,
    })
  })

  it('withholds the stopped-run warnings while the queue walks', () => {
    const state = bulkRunState(
      run({
        status: 'running',
        targets: [target(), target({ ref: 'r2', disposition: 'pending' })],
      }),
      tree([]),
      'Algebra',
      NO_JOBS,
    )
    expect(state).toMatchObject({ queueing: true, busy: true, stalled: 0, notStarted: 0 })
  })

  it('counts unverified and never-reached rows once the run stopped', () => {
    const state = bulkRunState(
      run({
        status: 'reconnect',
        targets: [target(), target({ ref: 'r2', disposition: 'pending' })],
      }),
      tree([]),
      'Algebra',
      NO_JOBS,
    )
    expect(state).toMatchObject({ queueing: false, busy: false, stalled: 1, notStarted: 1 })
  })
})

describe('bulkGate', () => {
  const idle = { ready: true, busy: false, otherBusy: false, locked: false }

  it('starts when ready, idle, unblocked and unlocked', () => {
    expect(bulkGate(idle)).toEqual({ disabled: false, reason: null })
  })

  it('asks to expand first, even while busy', () => {
    expect(bulkGate({ ...idle, ready: false, busy: true })).toEqual({
      disabled: true,
      reason: 'expand',
    })
  })

  it('is disabled without a reason while its own run is busy', () => {
    expect(bulkGate({ ...idle, busy: true, otherBusy: true, locked: true })).toEqual({
      disabled: true,
      reason: null,
    })
  })

  it('waits out the other run over the same rows before the Moodle lock', () => {
    expect(bulkGate({ ...idle, otherBusy: true, locked: true })).toEqual({
      disabled: true,
      reason: 'other-run',
    })
    expect(bulkGate({ ...idle, locked: true })).toEqual({ disabled: true, reason: 'moodle' })
  })
})

describe('targetOf', () => {
  const item: Item = {
    ref: 'r1',
    title: 'Recording',
    kind: 'lecture',
    media: 'unknown',
    expandable: false,
    section: 'Week 1',
    moodle: true,
  }

  it("sends the item's moodle flag and its best-known media", () => {
    expect(targetOf(item, 'Lecture 1', 'lecture')).toEqual({
      ref: 'r1',
      name: 'Lecture 1',
      kind: 'lecture',
      media: 'unknown',
      moodle: true,
    })
    expect(
      targetOf({ ...item, moodle: false, resolvedMedia: 'video' }, 'L', 'recitation'),
    ).toMatchObject({ media: 'video', moodle: false, kind: 'recitation' })
    expect(targetOf({ ...item, media: 'audio' }, 'L', 'lecture')).toMatchObject({ media: 'audio' })
  })
})

describe('captchaTimeoutCount', () => {
  it('counts only targets the run failed on an unsolved captcha', () => {
    const targets = [
      target({ ref: 'r1', disposition: 'queue-failed', code: 'site_captcha_timeout' }),
      target({ ref: 'r2', disposition: 'queue-failed', code: 'site_captcha_timeout' }),
      target({ ref: 'r3', disposition: 'queue-failed' }),
      target({ ref: 'r4' }),
    ]
    expect(captchaTimeoutCount(targets)).toBe(2)
    expect(captchaTimeoutCount([target()])).toBe(0)
  })
})

describe('upstreamErrorCount', () => {
  it('counts only targets the run failed on a Moodle 5xx', () => {
    const targets = [
      target({ ref: 'r1', disposition: 'queue-failed', code: 'moodle_upstream_error' }),
      target({ ref: 'r2', disposition: 'queue-failed', code: 'site_captcha_timeout' }),
      target({ ref: 'r3', disposition: 'queue-failed' }),
    ]
    expect(upstreamErrorCount(targets)).toBe(1)
    expect(upstreamErrorCount([target()])).toBe(0)
  })

  it('is not counted as stalled or not started', () => {
    const state = bulkRunState(
      run({
        status: 'done',
        targets: [target({ disposition: 'queue-failed', code: 'moodle_upstream_error' })],
      }),
      tree([]),
      'Algebra',
      NO_JOBS,
    )
    expect(state).toMatchObject({ upstreamFailed: 1, stalled: 0, notStarted: 0 })
  })
})

describe('targetDisposition', () => {
  it('re-resolves an unsupported row in a course run', () => {
    expect(targetDisposition({ scope: 'course', unsupported: true, skip: false })).toBe('pending')
  })
  it('keeps an unsupported row decided in a section run', () => {
    expect(targetDisposition({ unsupported: true, skip: false })).toBe('unsupported')
    expect(targetDisposition({ unsupported: true, skip: true })).toBe('unsupported')
  })
  it('leaves the other skip reasons alone in both scopes', () => {
    expect(targetDisposition({ scope: 'course', unsupported: false, skip: true })).toBe('skipped')
    expect(targetDisposition({ unsupported: false, skip: true })).toBe('skipped')
    expect(targetDisposition({ scope: 'course', unsupported: false, skip: false })).toBe('pending')
    expect(targetDisposition({ unsupported: false, skip: false })).toBe('pending')
  })
})

describe('declared-unsupported items', () => {
  it('rides on the target and is recorded unsupported even in a course run', () => {
    const unsupported = { code: 'material_type_unsupported', params: { file: 'a.xyz', ext: 'xyz' } }
    const item = { ref: 'r', title: 't', kind: 'lecture', media: 'material', unsupported } as never
    expect(targetOf(item, 'n', 'lecture').unsupported).toEqual(unsupported)
    expect(
      targetDisposition({ scope: 'course', unsupported: true, declared: true, skip: false }),
    ).toBe('unsupported')
    expect(targetDisposition({ scope: 'course', unsupported: true, skip: false })).toBe('pending')
  })
})
