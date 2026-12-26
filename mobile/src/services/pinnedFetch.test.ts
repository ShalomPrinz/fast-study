import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createGateway,
  GATEWAY_CERT_CHANGED,
  GatewayError,
  PIN_MISMATCH,
  type GatewayEvent,
} from './gateway'
import type { StreamData, StreamEnd, UploadJobStart } from './native'
import { createPinnedFetch, createPinnedUpload } from './pinnedFetch'

type Listener = (data: StreamData & StreamEnd) => void

const plugin = vi.hoisted(() => ({
  listeners: [] as { event: string; listener: (data: never) => void; removed: boolean }[],
  request: vi.fn(),
  cancelRequest: vi.fn(async (_options: { id: string }) => {}),
  openStream: vi.fn(),
  closeStream: vi.fn(async (_options: { id: string }) => {}),
  closeAllStreams: vi.fn(async () => {}),
  startUploadJob: vi.fn(),
}))

vi.mock('./native', () => ({
  Companion: {
    ensureLocalNetwork: async () => ({ granted: true }),
    request: plugin.request,
    cancelRequest: plugin.cancelRequest,
    openStream: plugin.openStream,
    closeStream: plugin.closeStream,
    closeAllStreams: plugin.closeAllStreams,
    startUploadJob: plugin.startUploadJob,
    addListener: async (event: string, listener: (data: never) => void) => {
      const entry = { event, listener, removed: false }
      plugin.listeners.push(entry)
      return { remove: async () => void (entry.removed = true) }
    },
  },
}))

function emit(event: 'streamData' | 'streamEnd', data: Partial<StreamData & StreamEnd>) {
  for (const entry of plugin.listeners) {
    if (entry.event === event && !entry.removed)
      (entry.listener as Listener)(data as StreamData & StreamEnd)
  }
}

const PIN = 'AB:CD'

beforeEach(() => {
  plugin.listeners.length = 0
  plugin.request.mockReset()
  plugin.cancelRequest.mockClear()
  plugin.openStream.mockReset()
  plugin.closeStream.mockClear()
  plugin.startUploadJob.mockReset()
})

describe('createPinnedFetch', () => {
  it('sends a plain request through the plugin with the pin', async () => {
    plugin.request.mockResolvedValue({
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: '{"ok":true}',
    })
    const res = await createPinnedFetch(PIN)('https://10.0.0.1:1/pair', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"code":"x"}',
    })
    expect(await res.json()).toEqual({ ok: true })
    expect(plugin.request).toHaveBeenCalledWith({
      id: expect.any(String),
      url: 'https://10.0.0.1:1/pair',
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"code":"x"}',
      pin: PIN,
    })
  })

  it('asks the plugin for an image as base64 and hands back its bytes', async () => {
    plugin.request.mockResolvedValue({
      status: 200,
      headers: { 'content-type': 'image/png' },
      body: btoa(String.fromCharCode(137, 80, 78, 71, 255)),
    })
    const res = await createPinnedFetch(PIN)('https://10.0.0.1:1/fig1.png', {
      headers: { Accept: 'image/*' },
    })
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([137, 80, 78, 71, 255])
    expect(plugin.request).toHaveBeenCalledWith(expect.objectContaining({ binary: true }))
  })

  it('asks the plugin for a PDF as base64', async () => {
    plugin.request.mockResolvedValue({
      status: 200,
      headers: { 'content-type': 'application/pdf' },
      body: btoa('%PDF'),
    })
    const res = await createPinnedFetch(PIN)('https://10.0.0.1:1/summary.pdf', {
      headers: { Accept: 'application/pdf' },
    })
    expect(await res.text()).toBe('%PDF')
    expect(plugin.request).toHaveBeenCalledWith(expect.objectContaining({ binary: true }))
  })

  it('reads a failed image request as text', async () => {
    plugin.request.mockResolvedValue({
      status: 404,
      headers: { 'content-type': 'application/json' },
      body: '{"code":"file_not_found"}',
    })
    const res = await createPinnedFetch(PIN)('https://10.0.0.1:1/fig1.png', {
      headers: { Accept: 'image/*' },
    })
    expect(await res.json()).toEqual({ code: 'file_not_found' })
  })

  it('turns a pin mismatch into gateway_cert_changed', async () => {
    plugin.request.mockRejectedValue(Object.assign(new Error('mismatch'), { code: PIN_MISMATCH }))
    const gateway = createGateway({
      baseUrl: 'https://10.0.0.1:1',
      token: 't',
      fetch: createPinnedFetch(PIN),
    })
    const err = await gateway.get('/gateway/hello').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(GatewayError)
    expect((err as GatewayError).code).toBe(GATEWAY_CERT_CHANGED)
  })

  it('cancels an aborted request natively and rejects with the abort', async () => {
    let refuse!: (err: unknown) => void
    plugin.request.mockReturnValue(new Promise((_, reject) => (refuse = reject)))
    plugin.cancelRequest.mockImplementationOnce(async () => refuse({ code: 'offline' }))
    const gateway = createGateway({
      baseUrl: 'https://10.0.0.1:1',
      token: 't',
      fetch: createPinnedFetch(PIN),
    })
    const controller = new AbortController()
    const hello = gateway.health(controller.signal)
    await vi.waitFor(() => expect(plugin.request).toHaveBeenCalled())
    const { id } = plugin.request.mock.calls[0][0] as { id: string }

    controller.abort()
    await expect(hello).rejects.toBe(controller.signal.reason)
    expect(plugin.cancelRequest).toHaveBeenCalledWith({ id })
  })

  it('leaves an answered request alone when its signal aborts later', async () => {
    plugin.request.mockResolvedValue({ status: 200, headers: {}, body: '{}' })
    const controller = new AbortController()
    await createPinnedFetch(PIN)('https://10.0.0.1:1/gateway/hello', { signal: controller.signal })
    controller.abort()
    expect(plugin.cancelRequest).not.toHaveBeenCalled()
  })

  it('streams the SSE body from plugin events and closes it natively on abort', async () => {
    plugin.openStream.mockImplementation(async ({ id }: { id: string }) => {
      queueMicrotask(() => {
        emit('streamData', { id, chunk: 'event: notify\ndata: {"to' })
        emit('streamData', { id: 'another', chunk: 'data: stray\n\n' })
        emit('streamData', { id, chunk: 'pics":["runner"]}\n\n' })
      })
      return { status: 200, headers: { 'content-type': 'text/event-stream' } }
    })
    const gateway = createGateway({
      baseUrl: 'https://10.0.0.1:1',
      token: 't',
      fetch: createPinnedFetch(PIN),
    })
    const controller = new AbortController()
    const events: GatewayEvent[] = []
    const done = gateway.events('/database/events', (e) => events.push(e), controller.signal)

    await vi.waitFor(() => expect(events).toHaveLength(1))
    expect(events[0]).toEqual({ event: 'notify', data: '{"topics":["runner"]}', id: undefined })
    const { id } = plugin.openStream.mock.calls[0][0] as { id: string }

    controller.abort()
    await done
    expect(plugin.closeStream).toHaveBeenCalledWith({ id })
    await vi.waitFor(() => expect(plugin.listeners.every((l) => l.removed)).toBe(true))
  })

  it('ends the body when the plugin reports the stream ended', async () => {
    plugin.openStream.mockImplementation(async ({ id }: { id: string }) => {
      queueMicrotask(() => {
        emit('streamData', { id, chunk: 'data: one\n\n' })
        emit('streamEnd', { id })
      })
      return { status: 200, headers: {} }
    })
    const res = await createPinnedFetch(PIN)('https://10.0.0.1:1/database/events', {
      headers: { Accept: 'text/event-stream' },
    })
    expect(await res.text()).toBe('data: one\n\n')
    expect(plugin.closeStream).not.toHaveBeenCalled()
  })

  it('answers a refused stream with its status and body', async () => {
    plugin.openStream.mockResolvedValue({
      status: 401,
      headers: { 'content-type': 'application/json' },
      body: '{"error":"no","code":"gateway_unauthorized","params":{}}',
    })
    const res = await createPinnedFetch(PIN)('https://10.0.0.1:1/database/events', {
      headers: { Accept: 'text/event-stream' },
    })
    expect(res.status).toBe(401)
    expect((await res.json()).code).toBe('gateway_unauthorized')
  })

  it('closes leftover streams once, before the first, and never reuses an id', async () => {
    plugin.openStream.mockImplementation(async ({ id }: { id: string }) => {
      queueMicrotask(() => emit('streamEnd', { id }))
      return { status: 200, headers: {} }
    })
    const pinned = createPinnedFetch(PIN)
    const init = { headers: { Accept: 'text/event-stream' } }
    await (await pinned('https://10.0.0.1:1/database/events', init)).text()
    await (await createPinnedFetch(PIN)('https://10.0.0.1:1/database/events', init)).text()

    expect(plugin.closeAllStreams).toHaveBeenCalledTimes(1)
    expect(plugin.closeAllStreams.mock.invocationCallOrder[0]).toBeLessThan(
      plugin.openStream.mock.invocationCallOrder[0],
    )
    const [first, second] = plugin.openStream.mock.calls.map((c) => (c[0] as { id: string }).id)
    expect(first).not.toBe(second)
  })
})

describe('createPinnedUpload', () => {
  const JOB: UploadJobStart = {
    id: 'j',
    steps: [{ url: 'https://pc/x', method: 'PUT', headers: { A: 'b' }, fileId: 'f1' }],
    total: 42,
    meta: '{}',
    notice: { channel: 'c', uploading: 'u', done: 'd', failed: 'f', cancel: 'x' },
  }

  it('starts the job in the native service with the pin', async () => {
    plugin.startUploadJob.mockResolvedValue(undefined)
    await createPinnedUpload(PIN)(JOB)
    expect(plugin.startUploadJob).toHaveBeenCalledWith({ ...JOB, pin: PIN })
  })

  it("rejects with the plugin's code when the job cannot start", async () => {
    plugin.startUploadJob.mockRejectedValue({ message: 'Unknown file', code: 'file_unknown' })
    await expect(createPinnedUpload(PIN)(JOB)).rejects.toMatchObject({ code: 'file_unknown' })
  })
})
