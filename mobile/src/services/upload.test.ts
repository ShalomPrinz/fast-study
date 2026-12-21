import { describe, expect, it } from 'vitest'
import { createFakeGateway, failure, json } from './fakeGateway'
import { createGateway, GatewayError, type UploadRequest } from './gateway'
import type { PhoneFile } from './native'
import { createUploads, planUpload, sendUpload, totalOf, type UploadPlan } from './upload'

const file = (id: string, name: string | null, size: number | null = 10): PhoneFile => ({
  id,
  name,
  size,
  type: null,
})

describe('planUpload', () => {
  it('takes one .mp4 as the video and the supported materials, and names the rest', () => {
    const plan = planUpload([
      file('a', 'Lec.MP4'),
      file('b', 'slides.pdf'),
      file('c', 'second.mp4'),
      file('d', 'clip.mov'),
      file('e', null),
      file('f', 'notes.docx'),
    ])
    expect(plan.source).toMatchObject({ file: { id: 'a' }, audio: false, ext: 'mp4' })
    expect(plan.materials.map((f) => f.id)).toEqual(['b', 'f'])
    expect(plan.skipped.map(({ file, reason }) => [file.id, reason])).toEqual([
      ['c', 'second_source'],
      ['d', 'unsupported'],
      ['e', 'unsupported'],
    ])
  })

  it('takes an audio file as the source, and skips any second source of either kind', () => {
    const plan = planUpload([
      file('a', 'Talk.M4A'),
      file('b', 'lec.mp4'),
      file('c', 'other.wav'),
      file('d', 'clip.webm'),
      file('e', 'slides.pdf'),
    ])
    expect(plan.source).toMatchObject({ file: { id: 'a' }, audio: true, ext: 'm4a' })
    expect(plan.materials.map((f) => f.id)).toEqual(['e'])
    expect(plan.skipped.map(({ file, reason }) => [file.id, reason])).toEqual([
      ['b', 'second_source'],
      ['c', 'second_source'],
      ['d', 'unsupported'],
    ])
  })

  it('totals the sizes, or none when one is unknown', () => {
    expect(totalOf(planUpload([file('a', 'v.mp4', 100), file('b', 'x.pdf', 5)]))).toBe(105)
    expect(totalOf(planUpload([file('a', 'v.mp4', null)]))).toBeNull()
  })
})

// A gateway whose file transport records each upload and answers from `routes`.
function setup(routes: Record<string, () => Response>) {
  const sent: UploadRequest[] = []
  const fake = createFakeGateway({
    routes: {
      'POST /database/notify': () => json({}),
      'POST /backend/courses/C/lectures/R%201/video-arrived': () => json({ status: 'queued' }),
      ...routes,
    },
  })
  const gateway = createGateway({
    baseUrl: 'https://pc:1',
    token: 't',
    fetch: fake.fetch,
    upload: async (request) => {
      sent.push(request)
      request.onProgress?.(request.file.size ?? 0)
      const path = new URL(request.url).pathname
      return /\/(video|audio)$/.test(path) ? json({}) : json({ name: 'material.1.pdf' })
    },
  })
  return { fake, gateway, sent }
}

const PLAN: UploadPlan = planUpload([file('v', 'v.mp4', 100), file('m', 'my notes.pdf', 5)])
const TARGET = { course: 'C', lecture: 'R 1', kind: 'recitation' as const }

describe('sendUpload', () => {
  it('checks the video target, sends materials before the video, then reports its arrival', async () => {
    const { fake, gateway, sent } = setup({
      'GET /database/courses/C/lectures/R%201/video/check': () =>
        new Response(null, { status: 204 }),
    })
    const progress: number[] = []
    await sendUpload(gateway, TARGET, PLAN, {
      onProgress: (n) => progress.push(n),
      signal: new AbortController().signal,
    })
    expect(sent.map((r) => [r.method, r.url, r.headers['Content-Type']])).toEqual([
      [
        'POST',
        'https://pc:1/database/courses/C/lectures/R%201/materials?filename=my%20notes.pdf&kind=recitation',
        'application/pdf',
      ],
      ['PUT', 'https://pc:1/database/courses/C/lectures/R%201/video?kind=recitation', 'video/mp4'],
    ])
    expect(sent[0].headers.Authorization).toBe('Bearer t')
    expect(progress.at(-1)).toBe(105)
    const calls = fake.requests.map((r) => `${r.method} ${new URL(r.url).pathname}`)
    expect(calls).toEqual([
      'GET /database/courses/C/lectures/R%201/video/check',
      'POST /backend/courses/C/lectures/R%201/video-arrived',
      'POST /database/notify',
    ])
  })

  it('checks and sends an audio source with its ext and type, then reports its arrival', async () => {
    const { fake, gateway, sent } = setup({
      'GET /database/courses/C/lectures/R%201/audio/check': () =>
        new Response(null, { status: 204 }),
    })
    await sendUpload(gateway, TARGET, planUpload([file('a', 'talk.m4a', 50)]), {
      onProgress: () => {},
      signal: new AbortController().signal,
    })
    expect(sent.map((r) => [r.method, r.url, r.headers['Content-Type']])).toEqual([
      [
        'PUT',
        'https://pc:1/database/courses/C/lectures/R%201/audio?ext=m4a&kind=recitation',
        'audio/mp4',
      ],
    ])
    expect(fake.requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      'GET https://pc:1/database/courses/C/lectures/R%201/audio/check?ext=m4a&kind=recitation',
      'POST https://pc:1/backend/courses/C/lectures/R%201/video-arrived?kind=recitation',
    ])
  })

  it('sends nothing when the video target is refused', async () => {
    const { gateway, sent } = setup({
      'GET /database/courses/C/lectures/R%201/video/check': () =>
        failure(423, 'file_locked', { file: 'video.mp4' }),
    })
    const err = await sendUpload(gateway, TARGET, PLAN, {
      onProgress: () => {},
      signal: new AbortController().signal,
    }).catch((e: unknown) => e)
    expect((err as GatewayError).code).toBe('file_locked')
    expect(sent).toEqual([])
  })
})

describe('createUploads', () => {
  it('tracks an upload to done, and a cancelled one as cancelled', async () => {
    const { gateway } = setup({
      'GET /database/courses/C/lectures/R%201/video/check': () =>
        new Response(null, { status: 204 }),
    })
    const uploads = createUploads()
    uploads.start(gateway, TARGET, PLAN)
    expect(uploads.list()[0]).toMatchObject({ status: 'uploading', total: 105 })
    await expect.poll(() => uploads.list()[0].status).toBe('done')

    const stuck = createGateway({
      baseUrl: 'https://pc:1',
      token: 't',
      fetch: async () => json({}),
      upload: ({ signal }) =>
        new Promise((_, reject) => signal?.addEventListener('abort', () => reject(signal.reason))),
    })
    uploads.start(stuck, TARGET, planUpload([file('m', 'a.pdf')]))
    const id = uploads.list()[0].id
    uploads.cancel(id)
    await expect.poll(() => uploads.list()[0].status).toBe('cancelled')
  })
})
