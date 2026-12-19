import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Course, Lecture } from '@/types'
import { createFakeGateway, failure, json } from './fakeGateway'
import { createGateway, GatewayError } from './gateway'
import {
  DOWNLOAD_PATH,
  lastCourse,
  lectureExists,
  linkIn,
  nextLectureName,
  onShared,
  preselect,
  rememberCourse,
  startDownload,
} from './share'

const native = vi.hoisted(() => ({
  queue: [] as (string | null)[],
  listener: null as null | (() => void),
}))
vi.mock('./native', () => ({
  Companion: {
    takeShared: async () => ({ text: native.queue.shift() ?? null }),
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

describe('nextLectureName', () => {
  it("continues the course's own naming past its highest number", () => {
    expect(nextLectureName(course(['הרצאה 2', 'הרצאה 10', 'הרצאה 9']), 'Lecture')).toBe('הרצאה 11')
  })

  it('counts recitations only in a lectures-only course', () => {
    expect(nextLectureName(course(['Lecture 3'], ['Recitation 5']), 'Lecture')).toBe('Lecture 4')
    expect(nextLectureName(course(['Lecture 3'], ['Recitation 5'], true), 'Lecture')).toBe(
      'Recitation 6',
    )
  })

  it('falls back to the given prefix when nothing is numbered', () => {
    expect(nextLectureName(course(['Intro']), 'הרצאה')).toBe('הרצאה 1')
    expect(nextLectureName(undefined, 'Lecture')).toBe('Lecture 1')
  })
})

describe('lectureExists', () => {
  it('matches a name trimmed and case-folded', () => {
    expect(lectureExists(course(['Lecture 1']), ' lecture 1 ')).toBe(true)
    expect(lectureExists(course(['Lecture 1']), 'Lecture 2')).toBe(false)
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
    native.queue = ['https://a']
    const got: string[] = []
    const stop = onShared((text) => got.push(text))
    await vi.waitFor(() => expect(got).toEqual(['https://a']))
    native.queue.push('https://b')
    native.listener?.()
    await vi.waitFor(() => expect(got).toEqual(['https://a', 'https://b']))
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
      startDownload(gateway, { url: 'https://y', course: 'C', lecture: 'Lecture 4' }),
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
    const err = await startDownload(gateway, { url: 'https://y', course: 'C', lecture: 'L' }).catch(
      (e: unknown) => e,
    )
    expect(err).toBeInstanceOf(GatewayError)
    expect((err as GatewayError).code).toBe('moodle_busy')
  })
})
