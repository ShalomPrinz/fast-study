import { describe, expect, it, vi } from 'vitest'
import {
  createGateway,
  GATEWAY_BAD_RESPONSE,
  GATEWAY_CERT_CHANGED,
  GATEWAY_OFFLINE,
  GATEWAY_UNAUTHORIZED,
  GatewayError,
  jobFailure,
  PIN_MISMATCH,
  type GatewayEvent,
} from './gateway'
import type { JobNotice, UploadJobStart } from './native'
import { createFakeGateway, failure, json, sse, type FakeRoute } from './fakeGateway'

const TOKEN = 'device-token'

function setup(routes: Record<string, FakeRoute>, token = TOKEN) {
  const fake = createFakeGateway({ routes, token: TOKEN })
  const gateway = createGateway({
    baseUrl: 'https://desktop.local:8443/',
    token,
    fetch: fake.fetch,
  })
  return { fake, gateway }
}

async function caught(promise: Promise<unknown>): Promise<GatewayError> {
  const err = await promise.then(
    () => null,
    (e: unknown) => e,
  )
  expect(err).toBeInstanceOf(GatewayError)
  return err as GatewayError
}

describe('gateway requests', () => {
  it('sends the device token as a bearer header and parses JSON', async () => {
    const { fake, gateway } = setup({ 'GET /courses': () => json([{ name: 'Algebra' }]) })
    await expect(gateway.get('/courses')).resolves.toEqual([{ name: 'Algebra' }])
    expect(fake.requests[0].headers.get('Authorization')).toBe(`Bearer ${TOKEN}`)
    expect(fake.requests[0].url).toBe('https://desktop.local:8443/courses')
  })

  it('reads a figure as bytes, asking for an image', async () => {
    const { fake, gateway } = setup({
      'GET /fig': () => new Response(new Uint8Array([137, 80, 78, 71]), { status: 200 }),
    })
    const blob = await gateway.blob('/fig', 'image/*')
    expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([137, 80, 78, 71])
    expect(fake.requests[0].headers.get('Accept')).toBe('image/*')
  })

  it('posts a JSON body and reads an empty reply as undefined', async () => {
    const { fake, gateway } = setup({ 'POST /run': () => new Response(null, { status: 204 }) })
    await expect(gateway.post('/run', { lecture: 'L1' })).resolves.toBeUndefined()
    expect(await fake.requests[0].json()).toEqual({ lecture: 'L1' })
    expect(fake.requests[0].headers.get('Content-Type')).toBe('application/json')
  })

  it('carries a service failure body as code and params', async () => {
    const { gateway } = setup({
      'GET /courses': () => failure(409, 'runner_busy', { lecture: 'L1' }, 'busy'),
    })
    const err = await caught(gateway.get('/courses'))
    expect(err.code).toBe('runner_busy')
    expect(err.params).toEqual({ lecture: 'L1' })
    expect(err.message).toBe('busy')
  })

  it("keeps a relayed service failure's error text as the message", async () => {
    const { gateway } = setup({
      'POST /settings': () =>
        json(
          { error: 'Data root /srv is not writable', code: 'data_root_unwritable', params: {} },
          400,
        ),
    })
    const err = await caught(gateway.post('/settings', {}))
    expect([err.code, err.message]).toEqual([
      'data_root_unwritable',
      'Data root /srv is not writable',
    ])
  })

  it('falls back to the status when a failure body has no code', async () => {
    const { gateway } = setup({ 'GET /x': () => new Response('oops', { status: 500 }) })
    const err = await caught(gateway.get('/x'))
    expect([err.code, err.params]).toEqual([GATEWAY_BAD_RESPONSE, { status: 500 }])
  })

  it('maps a 401 to gateway_unauthorized', async () => {
    const { gateway } = setup({ 'GET /gateway/hello': () => json({ ok: true }) }, 'stale-token')
    expect((await caught(gateway.health())).code).toBe(GATEWAY_UNAUTHORIZED)
  })

  it('maps an unreachable desktop to gateway_offline', async () => {
    const { fake, gateway } = setup({ 'GET /gateway/hello': () => json({ ok: true }) })
    fake.offline = true
    expect((await caught(gateway.health())).code).toBe(GATEWAY_OFFLINE)
    fake.offline = false
    await expect(gateway.health()).resolves.toEqual({ ok: true })
  })
})

describe('gateway events', () => {
  it('parses events split across chunk boundaries', async () => {
    const { fake, gateway } = setup({
      'GET /events': () =>
        sse([
          ': hello\n\nevent: prog',
          'ress\ndata: {"pct":',
          '40}\r',
          '\n\r\ndata: line one\ndata: line two\n',
          '\nid: 7\ndata: last\n\n',
        ]),
    })
    const events: GatewayEvent[] = []
    await gateway.events('/events', (e) => events.push(e))
    expect(events).toEqual([
      { event: 'progress', data: '{"pct":40}', id: undefined },
      { event: 'message', data: 'line one\nline two', id: undefined },
      { event: 'message', data: 'last', id: '7' },
    ])
    expect(fake.requests[0].headers.get('Authorization')).toBe(`Bearer ${TOKEN}`)
  })

  it('drops an event the stream ends before finishing', async () => {
    const { gateway } = setup({ 'GET /events': () => sse(['data: whole\n\ndata: cut']) })
    const events: GatewayEvent[] = []
    await gateway.events('/events', (e) => events.push(e))
    expect(events.map((e) => e.data)).toEqual(['whole'])
  })

  it('calls onOpen once the head is in, and not for a refused stream', async () => {
    const { gateway } = setup({ 'GET /events': () => sse(['data: a\n\n']) })
    const order: string[] = []
    await gateway.events(
      '/events',
      () => order.push('event'),
      undefined,
      () => order.push('open'),
    )
    expect(order).toEqual(['open', 'event'])

    const refused = setup({ 'GET /events': () => sse([]) }, 'stale-token').gateway
    const onOpen = vi.fn()
    await caught(refused.events('/events', () => {}, undefined, onOpen))
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('rejects with the same mapping as a request', async () => {
    const { gateway } = setup({ 'GET /events': () => sse([]) }, 'stale-token')
    expect((await caught(gateway.events('/events', () => {}))).code).toBe(GATEWAY_UNAUTHORIZED)
  })

  it('resolves quietly when aborted mid-stream', async () => {
    const { gateway } = setup({ 'GET /events': (req) => sse(['data: a\n\n'], req.signal) })
    const controller = new AbortController()
    const events: string[] = []
    const done = gateway.events(
      '/events',
      (e) => {
        events.push(e.data)
        controller.abort()
      },
      controller.signal,
    )
    await expect(done).resolves.toBeUndefined()
    expect(events).toEqual(['a'])
  })

  it('resolves quietly when aborted mid-stream with a reason', async () => {
    const { gateway } = setup({ 'GET /events': (req) => sse(['data: a\n\n'], req.signal) })
    const controller = new AbortController()
    const done = gateway.events(
      '/events',
      () => controller.abort('left the screen'),
      controller.signal,
    )
    await expect(done).resolves.toBeUndefined()
  })

  it('resolves quietly when aborted before connecting', async () => {
    const { gateway } = setup({ 'GET /events': () => sse([]) })
    const controller = new AbortController()
    controller.abort()
    await expect(gateway.events('/events', () => {}, controller.signal)).resolves.toBeUndefined()
  })
})

describe('startUpload', () => {
  const JOB = { id: 'j', total: 1, meta: '', notice: {} as JobNotice }

  it('hands each step to the transport with its URL, token and type', async () => {
    const seen: UploadJobStart[] = []
    const gateway = createGateway({
      baseUrl: 'https://pc:1/',
      token: 'tok',
      upload: async (job) => void seen.push(job),
    })
    await gateway.startUpload({
      ...JOB,
      steps: [
        { method: 'PUT', path: '/v', file: { id: 'f' }, type: 'video/mp4' },
        { method: 'POST', path: '/a', optional: true },
        { method: 'POST', path: '/n', json: { topics: ['tree'] }, always: true },
      ],
    })
    expect(seen[0]).toMatchObject({ id: 'j', total: 1 })
    expect(seen[0].steps).toEqual([
      {
        url: 'https://pc:1/v',
        method: 'PUT',
        headers: {
          Authorization: 'Bearer tok',
          Accept: 'application/json',
          'Content-Type': 'video/mp4',
        },
        fileId: 'f',
        optional: undefined,
        always: undefined,
      },
      {
        url: 'https://pc:1/a',
        method: 'POST',
        headers: { Authorization: 'Bearer tok', Accept: 'application/json' },
        optional: true,
        always: undefined,
      },
      {
        url: 'https://pc:1/n',
        method: 'POST',
        headers: {
          Authorization: 'Bearer tok',
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: '{"topics":["tree"]}',
        optional: undefined,
        always: true,
      },
    ])
  })

  it('fails as offline with no file transport, and as a changed cert on a pin mismatch', async () => {
    const none = createGateway({ baseUrl: 'https://pc:1', token: 't' })
    await expect(none.startUpload({ ...JOB, steps: [] })).rejects.toMatchObject({
      code: GATEWAY_OFFLINE,
    })
    const pinned = createGateway({
      baseUrl: 'https://pc:1',
      token: 't',
      upload: async () => {
        throw Object.assign(new TypeError('x'), { code: PIN_MISMATCH })
      },
    })
    await expect(pinned.startUpload({ ...JOB, steps: [] })).rejects.toMatchObject({
      code: GATEWAY_CERT_CHANGED,
    })
  })
})

describe('jobFailure', () => {
  it("reads a failed step's coded answer, its status, or the transport's code", async () => {
    const coded = { status: 409, body: JSON.stringify({ error: 'x', code: 'name_reserved' }) }
    expect((await jobFailure({ answer: coded })).code).toBe('name_reserved')
    expect((await jobFailure({ answer: { status: 401, body: '' } })).code).toBe(
      GATEWAY_UNAUTHORIZED,
    )
    expect((await jobFailure({ answer: { status: 500, body: 'oops' } })).code).toBe(
      GATEWAY_BAD_RESPONSE,
    )
    expect((await jobFailure({ code: 'pin_mismatch' })).code).toBe(GATEWAY_CERT_CHANGED)
    expect((await jobFailure({ code: 'offline' })).code).toBe(GATEWAY_OFFLINE)
  })

  it("keeps the phone's own refusals rather than reading them as an unreachable desktop", async () => {
    expect((await jobFailure({ code: 'upload_time_limit' })).code).toBe('upload_time_limit')
    expect((await jobFailure({ code: 'upload_not_allowed' })).code).toBe('upload_not_allowed')
    const refused = createGateway({
      baseUrl: 'https://pc:1',
      token: 't',
      upload: async () => {
        throw Object.assign(new TypeError('x'), { code: 'file_unreadable' })
      },
    })
    await expect(
      refused.startUpload({ id: 'j', total: 1, meta: '', notice: {} as JobNotice, steps: [] }),
    ).rejects.toMatchObject({ code: 'file_unreadable' })
  })
})
