import { describe, expect, it, vi } from 'vitest'
import { createFakeGateway, failure, json } from './fakeGateway'
import { createGateway, GatewayError } from './gateway'
import type { JobNotice, PhoneFile, UploadJob, UploadJobStart } from './native'
import {
  createUploads,
  planUpload,
  sendUpload,
  stepsOf,
  totalOf,
  type JobHost,
  type UploadPlan,
} from './upload'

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

vi.mock('./native', () => ({ Companion: {} }))

const NOTICE: JobNotice = { channel: 'c', uploading: 'u', done: 'd', failed: 'f', cancel: 'x' }

// A gateway whose upload transport records each job started, the check answered from `routes`.
function setup(routes: Record<string, () => Response>) {
  const started: UploadJobStart[] = []
  const fake = createFakeGateway({ routes })
  const gateway = createGateway({
    baseUrl: 'https://pc:1',
    token: 't',
    fetch: fake.fetch,
    upload: async (job) => void started.push(job),
  })
  return { fake, gateway, started }
}

const PLAN: UploadPlan = planUpload([file('v', 'v.mp4', 100), file('m', 'my notes.pdf', 5)])
const TARGET = { course: 'C', lecture: 'R 1', kind: 'recitation' as const }
const VIDEO_CHECK = {
  'GET /database/courses/C/lectures/R%201/video/check': () => new Response(null, { status: 204 }),
}

describe('stepsOf', () => {
  it('sends materials before the video, then its arrival, and tells the tree even after a failure', () => {
    expect(stepsOf(TARGET, PLAN)).toEqual([
      {
        method: 'POST',
        path: '/database/courses/C/lectures/R%201/materials?filename=my%20notes.pdf&kind=recitation',
        file: PLAN.materials[0],
        type: 'application/pdf',
      },
      {
        method: 'PUT',
        path: '/database/courses/C/lectures/R%201/video?kind=recitation',
        file: PLAN.source?.file,
        type: 'video/mp4',
      },
      {
        method: 'POST',
        path: '/backend/courses/C/lectures/R%201/video-arrived?kind=recitation',
        optional: true,
      },
      {
        method: 'POST',
        path: '/database/notify',
        json: { topics: ['tree'] },
        optional: true,
        always: true,
      },
    ])
  })

  it('sends an audio source with its ext and type, and no tree notify without materials', () => {
    const steps = stepsOf(TARGET, planUpload([file('a', 'talk.m4a', 50)]))
    expect(steps.map(({ method, path, type }) => [method, path, type])).toEqual([
      ['PUT', '/database/courses/C/lectures/R%201/audio?ext=m4a&kind=recitation', 'audio/mp4'],
      ['POST', '/backend/courses/C/lectures/R%201/video-arrived?kind=recitation', undefined],
    ])
  })
})

describe('sendUpload', () => {
  it("checks the source's target, then starts the job with its steps, total and target", async () => {
    const { fake, gateway, started } = setup(VIDEO_CHECK)
    await sendUpload(gateway, 'j', TARGET, PLAN, NOTICE)
    expect(fake.requests.map((r) => `${r.method} ${new URL(r.url).pathname}`)).toEqual([
      'GET /database/courses/C/lectures/R%201/video/check',
    ])
    expect(started).toHaveLength(1)
    expect(started[0]).toMatchObject({ id: 'j', total: 105, notice: NOTICE })
    expect(JSON.parse(started[0].meta)).toEqual(TARGET)
    expect(started[0].steps.map((s) => s.fileId)).toEqual(['m', 'v', undefined, undefined])
  })

  it('checks an audio target with its ext', async () => {
    const { fake, gateway } = setup({
      'GET /database/courses/C/lectures/R%201/audio/check': () =>
        new Response(null, { status: 204 }),
    })
    await sendUpload(gateway, 'j', TARGET, planUpload([file('a', 'talk.m4a', 50)]), NOTICE)
    expect(fake.requests.map((r) => r.url)).toEqual([
      'https://pc:1/database/courses/C/lectures/R%201/audio/check?ext=m4a&kind=recitation',
    ])
  })

  it('starts nothing when the target is refused', async () => {
    const { gateway, started } = setup({
      'GET /database/courses/C/lectures/R%201/video/check': () =>
        failure(423, 'file_locked', { file: 'video.mp4' }),
    })
    const err = await sendUpload(gateway, 'j', TARGET, PLAN, NOTICE).catch((e: unknown) => e)
    expect((err as GatewayError).code).toBe('file_locked')
    expect(started).toEqual([])
  })
})

// The upload service, held in memory: `emit` plays the native side's job events.
function fakeHost(jobs: UploadJob[] = []) {
  let onJob: (job: UploadJob) => void = () => {}
  const cancelled: string[] = []
  const host: JobHost = {
    list: async () => jobs,
    cancel: async (id) => void cancelled.push(id),
    listen(listener) {
      onJob = listener
      return () => {}
    },
  }
  return { host, cancelled, emit: (job: UploadJob) => onJob(job) }
}

const job = (patch: Partial<UploadJob>): UploadJob => ({
  id: 'j',
  meta: JSON.stringify(TARGET),
  status: 'uploading',
  sent: 0,
  total: 105,
  ...patch,
})

describe('createUploads', () => {
  it("follows a started upload's service events to done", async () => {
    const { gateway, started } = setup(VIDEO_CHECK)
    const { host, emit } = fakeHost()
    const uploads = createUploads(host)
    uploads.start(gateway, TARGET, PLAN, NOTICE)
    expect(uploads.list()[0]).toMatchObject({ status: 'uploading', sent: 0, total: 105 })
    await expect.poll(() => started.length).toBe(1)
    const { id } = started[0]
    emit(job({ id, sent: 50 }))
    expect(uploads.list()).toHaveLength(1)
    expect(uploads.list()[0]).toMatchObject({ id, sent: 50, target: TARGET })
    expect(uploads.list()[0].cancellable).toBe(true)
    emit(job({ id, sent: 105, committed: true }))
    expect(uploads.list()[0]).toMatchObject({ status: 'uploading', cancellable: false })
    emit(job({ id, status: 'done', sent: 105 }))
    expect(uploads.list()[0].status).toBe('done')
  })

  it("lists the service's jobs from before the app opened, newest first, with a failure's code", async () => {
    const answer = { status: 409, body: JSON.stringify({ error: 'x', code: 'name_reserved' }) }
    const { host } = fakeHost([
      job({ id: 'old', status: 'failed', answer }),
      job({ id: 'new', status: 'uploading', sent: 10 }),
    ])
    const uploads = createUploads(host)
    await expect.poll(() => uploads.list().map((e) => e.id)).toEqual(['new', 'old'])
    await expect.poll(() => uploads.list()[1].code).toBe('name_reserved')
    expect(uploads.list()[1].status).toBe('failed')
  })

  it("skips a listed job that an event already reported, since the list's copy is older", async () => {
    let resolveList: (jobs: UploadJob[]) => void = () => {}
    const { host, emit } = fakeHost()
    host.list = () => new Promise((resolve) => (resolveList = resolve))
    const uploads = createUploads(host)
    emit(job({ id: 'j', status: 'done', sent: 105 }))
    resolveList([job({ id: 'j', status: 'uploading', sent: 90 }), job({ id: 'other' })])
    await expect.poll(() => uploads.list().length).toBe(2)
    expect(uploads.list().find((e) => e.id === 'j')?.status).toBe('done')
  })

  it('cancels a running job in the service, and one still checking before it starts', async () => {
    const { host, cancelled, emit } = fakeHost()
    const uploads = createUploads(host)
    emit(job({ id: 'running' }))
    uploads.cancel('running')
    await expect.poll(() => cancelled).toEqual(['running'])

    let answer = () => {}
    const started: UploadJobStart[] = []
    const slow = createGateway({
      baseUrl: 'https://pc:1',
      token: 't',
      fetch: () => new Promise<Response>((resolve) => (answer = () => resolve(json({})))),
      upload: async (j) => void started.push(j),
    })
    uploads.start(slow, TARGET, PLAN, NOTICE)
    const { id } = uploads.list()[0]
    uploads.cancel(id)
    answer()
    await expect.poll(() => uploads.list()[0].status).toBe('cancelled')
    expect(started).toEqual([])
  })

  it('fails an upload whose check is refused, with its code', async () => {
    const { gateway } = setup({
      'GET /database/courses/C/lectures/R%201/video/check': () =>
        failure(423, 'file_locked', { file: 'video.mp4' }),
    })
    const uploads = createUploads(fakeHost().host)
    uploads.start(gateway, TARGET, PLAN, NOTICE)
    await expect.poll(() => uploads.list()[0].status).toBe('failed')
    expect(uploads.list()[0].code).toBe('file_locked')
  })
})
