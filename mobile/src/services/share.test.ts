import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Course, Lecture } from '@/types'
import { createFakeGateway, failure, json } from './fakeGateway'
import { createGateway, GatewayError } from './gateway'
import {
  DOWNLOAD_PATH,
  canonicalName,
  lastCourse,
  lectureExists,
  linkIn,
  nextName,
  onShared,
  preselect,
  rememberCourse,
  startDownload,
  type Share,
} from './share'

const native = vi.hoisted(() => ({
  queue: [] as { text?: string | null; files?: unknown[] | null }[],
  listener: null as null | (() => void),
}))
vi.mock('./native', () => ({
  SCAN_CANCELLED: 'cancelled',
  Companion: {
    takeShared: async () => native.queue.shift() ?? { text: null, files: null },
    addListener: async (_event: string, listener: () => void) => {
      native.listener = listener
      return { remove: async () => void (native.listener = null) }
    },
  },
}))

const lecture = (name: string) => ({ name }) as Lecture
function course(lectures: string[], recitations: string[] = [], lectures_only = false): Course {
  return {
    name: 'C',
    lectures: lectures.map(lecture),
    recitations: recitations.map(lecture),
    lectures_only,
  } as unknown as Course
}

describe('linkIn', () => {
  it('takes the first link out of a shared sentence', () => {
    expect(linkIn('Watch "Intro" on YouTube https://youtu.be/abc?si=x and more')).toBe(
      'https://youtu.be/abc?si=x',
    )
  })

  it('drops punctuation that closes the sentence around the link', () => {
    expect(linkIn('(see https://moodle.example/mod/x.php?id=3).')).toBe(
      'https://moodle.example/mod/x.php?id=3',
    )
  })

  it('is null for text with no http(s) link', () => {
    expect(linkIn('just a note')).toBeNull()
    expect(linkIn('ftp://host/file')).toBeNull()
    expect(linkIn(null)).toBeNull()
  })
})

describe('nextName', () => {
  it("continues the course's own naming past its highest number", () => {
    expect(nextName(course(['הרצאה 2', 'הרצאה 10', 'הרצאה 9']), 'lecture', 'Lecture')).toBe(
      'הרצאה 11',
    )
  })

  it('counts recitations among lectures only in a lectures-only course', () => {
    expect(nextName(course(['Lecture 3'], ['Recitation 5']), 'lecture', 'Lecture')).toBe(
      'Lecture 4',
    )
    expect(nextName(course(['Lecture 3'], ['Recitation 5'], true), 'lecture', 'Lecture')).toBe(
      'Recitation 6',
    )
  })

  it('numbers a recitation from the recitations', () => {
    expect(nextName(course(['Lecture 7'], ['תרגול 2']), 'recitation', 'Recitation')).toBe('תרגול 3')
    expect(nextName(course(['Lecture 7']), 'recitation', 'תרגול')).toBe('תרגול 1')
  })

  it('falls back to the given prefix when nothing is numbered', () => {
    expect(nextName(course(['Intro']), 'lecture', 'הרצאה')).toBe('הרצאה 1')
    expect(nextName(undefined, 'lecture', 'Lecture')).toBe('Lecture 1')
  })
})

describe('lectureExists', () => {
  it('matches a name of the kind, trimmed and case-folded', () => {
    expect(lectureExists(course(['Lecture 1']), 'lecture', ' lecture 1 ')).toBe(true)
    expect(lectureExists(course(['Lecture 1']), 'lecture', 'Lecture 2')).toBe(false)
    expect(lectureExists(course(['Lecture 1']), 'recitation', 'Lecture 1')).toBe(false)
  })
})

describe('canonicalName', () => {
  it('sends the existing spelling, or the trimmed name when nothing matches', () => {
    expect(canonicalName(course(['Lecture 1']), 'lecture', ' lecture 1 ')).toBe('Lecture 1')
    expect(canonicalName(course(['Lecture 1']), 'lecture', ' New ')).toBe('New')
    expect(canonicalName(course([], ['R1']), 'recitation', 'r1')).toBe('R1')
  })

  it('lets an exact match win over a case-insensitive one', () => {
    expect(canonicalName(course(['R1', 'r1']), 'lecture', 'r1')).toBe('r1')
    expect(canonicalName(course(['R1', 'r1']), 'lecture', 'R1')).toBe('R1')
  })
})

describe('the last used course', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('is preselected while it still exists, else the first course', () => {
    expect(preselect(['A', 'B'], 'B')).toBe('B')
    expect(preselect(['A', 'B'], 'Gone')).toBe('A')
    expect(preselect([], 'B')).toBeNull()
  })

  it('round-trips through storage, and reads null without it', () => {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    })
    rememberCourse('Algebra')
    expect(lastCourse()).toBe('Algebra')
    vi.stubGlobal('localStorage', undefined)
    expect(lastCourse()).toBeNull()
  })
})

describe('onShared', () => {
  it('hands over the launch share, then each share that arrives while open', async () => {
    native.queue = [{ text: 'https://a' }]
    const got: Share[] = []
    const stop = onShared((share) => got.push(share))
    await vi.waitFor(() => expect(got.map((s) => s.kind)).toEqual(['text']))
    const file = { id: 'f1', name: 'a.mp4', size: 3, type: 'video/mp4' }
    native.queue.push({ text: null, files: [file] })
    native.listener?.()
    await vi.waitFor(() => expect(got[1]).toMatchObject({ kind: 'files', files: [file] }))
    expect(got[0]).toMatchObject({ kind: 'text', text: 'https://a' })
    expect(got[0].id).not.toBe(got[1].id)
    stop()
    await vi.waitFor(() => expect(native.listener).toBeNull())
  })
})

describe('startDownload', () => {
  it('posts the link as a lecture download into the chosen course', async () => {
    const fake = createFakeGateway({
      routes: { [`POST ${DOWNLOAD_PATH}`]: () => json({ jobId: 'j1', target: 'C/Lecture 4' }) },
    })
    const gateway = createGateway({ baseUrl: 'https://pc:1', token: 't', fetch: fake.fetch })
    await expect(
      startDownload(gateway, {
        url: 'https://y',
        course: 'C',
        lecture: 'Lecture 4',
        kind: 'lecture',
      }),
    ).resolves.toEqual({ jobId: 'j1', target: 'C/Lecture 4' })
    expect(await fake.requests[0].json()).toEqual({
      url: 'https://y',
      course: 'C',
      lecture: 'Lecture 4',
      kind: 'lecture',
    })
  })

  it("rejects with the downloader's code", async () => {
    const fake = createFakeGateway({
      routes: { [`POST ${DOWNLOAD_PATH}`]: () => failure(429, 'moodle_busy') },
    })
    const gateway = createGateway({ baseUrl: 'https://pc:1', token: 't', fetch: fake.fetch })
    const err = await startDownload(gateway, {
      url: 'https://y',
      course: 'C',
      lecture: 'L',
      kind: 'recitation',
    }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(GatewayError)
    expect((err as GatewayError).code).toBe('moodle_busy')
  })
})
