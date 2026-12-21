import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createGateway,
  GATEWAY_CERT_CHANGED,
  GatewayError,
  PIN_MISMATCH,
  type GatewayEvent,
} from './gateway'
import type { StreamData, StreamEnd } from './native'
import { createPinnedFetch, createPinnedUpload } from './pinnedFetch'

type Listener = (data: StreamData & StreamEnd) => void

const plugin = vi.hoisted(() => ({
  listeners: [] as { event: string; listener: (data: never) => void; removed: boolean }[],
  request: vi.fn(),
  openStream: vi.fn(),
  closeStream: vi.fn(async (_options: { id: string }) => {}),
  closeAllStreams: vi.fn(async () => {}),
  upload: vi.fn(),
  cancelUpload: vi.fn(async (_options: { id: string }) => {}),
}))

vi.mock('./native', () => ({
  Companion: {
    ensureLocalNetwork: async () => ({ granted: true }),
    request: plugin.request,
    openStream: plugin.openStream,
    closeStream: plugin.closeStream,
    closeAllStreams: plugin.closeAllStreams,
    upload: plugin.upload,
    cancelUpload: plugin.cancelUpload,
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
  plugin.openStream.mockReset()
  plugin.closeStream.mockClear()
  plugin.upload.mockReset()
  plugin.cancelUpload.mockClear()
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
  const FILE = { id: 'f1', size: 42 }

  it("sends the file by id with its size and reports only its own upload's progress", async () => {
    plugin.upload.mockImplementation(async ({ id }: { id: string }) => {
      for (const entry of plugin.listeners)
        if (entry.event === 'uploadProgress') {
          ;(entry.listener as (d: unknown) => void)({ id: 'other', sent: 1 })
          ;(entry.listener as (d: unknown) => void)({ id, sent: 42 })
        }
      return { status: 200, headers: { 'content-type': 'application/json' }, body: '{"name":"m"}' }
    })
    const seen: number[] = []
    const res = await createPinnedUpload(PIN)({
      url: 'https://pc/x',
      method: 'POST',
      headers: { A: 'b' },
      file: FILE,
      onProgress: (n) => seen.push(n),
    })
    expect(await res.json()).toEqual({ name: 'm' })
    expect(seen).toEqual([42])
    expect(plugin.upload.mock.calls[0][0]).toMatchObject({
      fileId: 'f1',
      pin: PIN,
      method: 'POST',
      headers: { A: 'b' },
    })
    expect(plugin.listeners.every((l) => l.removed)).toBe(true)
  })

  it('cancels natively on abort and rejects with the reason', async () => {
    let cancel = () => {}
    plugin.upload.mockImplementation(
      () => new Promise((_, reject) => (cancel = () => reject({ code: 'cancelled' }))),
    )
    plugin.cancelUpload.mockImplementation(async () => cancel())
    const controller = new AbortController()
    const sending = createPinnedUpload(PIN)({
      url: 'https://pc/x',
      method: 'PUT',
      headers: {},
      file: { id: 'f1', size: null },
      signal: controller.signal,
    })
    await vi.waitFor(() => expect(plugin.upload).toHaveBeenCalled())
    controller.abort('stop')
    await expect(sending).rejects.toBe('stop')
    expect(plugin.cancelUpload).toHaveBeenCalledWith({ id: plugin.upload.mock.calls[0][0].id })
  })
})
