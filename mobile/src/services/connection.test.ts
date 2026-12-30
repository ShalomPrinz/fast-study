import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createConnection,
  touches,
  touchesRunner,
  type HeartbeatTiming,
  type WireStatus,
} from './connection'
import { createFakeGateway, failure, HEARTBEAT_FRAME, json, type FakeRoute } from './fakeGateway'
import { PIN_MISMATCH } from './gateway'
import type { Pairing } from './pairing'

const store = vi.hoisted(() => new Map<string, string>())
vi.mock('./native', () => ({
  Companion: {
    secureGet: async ({ key }: { key: string }) => ({ value: store.get(key) ?? null }),
    secureSet: async ({ key, value }: { key: string; value: string }) => void store.set(key, value),
    secureRemove: async ({ key }: { key: string }) => void store.delete(key),
  },
}))

const TOKEN = 'device-token'
const PAIRING: Pairing = {
  port: 48211,
  addresses: ['10.0.0.1', '10.0.0.2'],
  fingerprint: 'AB:CD',
  token: TOKEN,
  deviceId: 'dev-1',
}

function statusOf(done: number): WireStatus {
  return { runner: { running: true, total: 3, done }, in_flight: [], queue: [] }
}

// An open SSE body the test writes to; it breaks when the request aborts, as a real one does.
interface LiveStream {
  send(text: string): void
  end(): void
}

function setup(
  options: {
    down?: string[]
    mismatch?: string[]
    // Hosts that never answer, as an address of another network; a request there ends only by its abort.
    silent?: string[]
    routes?: Record<string, FakeRoute>
    // Each stream sends a heartbeat this often while `desktop.asleep` is false.
    beatMs?: number
    heartbeat?: HeartbeatTiming
    hasLan?: () => Promise<boolean>
  } = {},
) {
  const streams: LiveStream[] = []
  const desktop = { asleep: false }
  let done = 0
  const fake = createFakeGateway({
    token: TOKEN,
    routes: {
      'GET /gateway/hello': () => json({ version: '1.0.0' }),
      'GET /backend/status': () => json(statusOf(done++)),
      'GET /database/events': (request) => {
        const encoder = new TextEncoder()
        let controller!: ReadableStreamDefaultController<Uint8Array>
        const body = new ReadableStream<Uint8Array>({
          start(c) {
            controller = c
          },
        })
        const beats =
          options.beatMs === undefined
            ? undefined
            : setInterval(() => {
                if (desktop.asleep) return
                try {
                  controller.enqueue(new TextEncoder().encode(HEARTBEAT_FRAME))
                } catch {
                  clearInterval(beats)
                }
              }, options.beatMs)
        request.signal.addEventListener('abort', () => {
          clearInterval(beats)
          try {
            controller.error(request.signal.reason)
          } catch {
            // already closed
          }
        })
        streams.push({
          send: (text) => controller.enqueue(encoder.encode(text)),
          end: () => controller.close(),
        })
        return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
      },
      ...options.routes,
    },
  })
  const down = options.down ?? []
  const mismatch = options.mismatch ?? []
  const silent = options.silent ?? []
  const dropped: string[] = []
  const fetchFor =
    (_pin: string): typeof fetch =>
    async (input, init) => {
      const host = new URL(new Request(input, init).url).hostname
      if (silent.includes(host)) {
        const { signal } = new Request(input, init)
        return new Promise((_, reject) =>
          signal.addEventListener('abort', () => {
            dropped.push(host)
            reject(signal.reason)
          }),
        )
      }
      if (down.includes(host)) throw new TypeError('Failed to fetch')
      if (mismatch.includes(host)) throw Object.assign(new TypeError('pin'), { code: PIN_MISMATCH })
      return fake.fetch(input, init)
    }
  const connection = createConnection(
    fetchFor,
    [0, 0, 0],
    options.heartbeat,
    undefined,
    undefined,
    options.hasLan,
    LAN_GONE,
  )
  const requestsTo = (path: string) =>
    fake.requests.filter((r) => new URL(r.url).pathname === path).length
  const statusRequests = () => requestsTo('/backend/status')
  return { fake, connection, streams, statusRequests, requestsTo, desktop, dropped }
}

const LAN_GONE = 50
const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

beforeEach(() => {
  store.clear()
  store.set('pairing', JSON.stringify(PAIRING))
})

describe('touchesRunner', () => {
  it.each([
    ['{"topics":["runner"]}', true],
    ['{"topics":["tree","runner"]}', true],
    ['{}', true],
    ['{"topics":[]}', true],
    ['{"topics":["somethingnew"]}', true],
    ['not json', true],
    ['{"topics":["tree"]}', false],
    ['{"topics":["tree","settings","drive"]}', false],
  ])('%s → %s', (data, expected) => {
    expect(touchesRunner(data)).toBe(expected)
  })
})

describe('touches', () => {
  it.each([
    ['{"topics":["tree"]}', true],
    ['{"topics":["runner"]}', false],
    ['{"topics":[]}', true],
    ['{"topics":["somethingnew"]}', true],
  ])('%s touches tree → %s', (data, expected) => {
    expect(touches(data, 'tree')).toBe(expected)
  })
})

const QUICK: HeartbeatTiming = { silenceMs: 80, graceMs: 2000, retryMs: 20 }

describe('heartbeat', () => {
  it('shows Reconnecting when heartbeats stop and clears it once a stream opens again', async () => {
    const { fake, connection, streams, desktop } = setup({ beatMs: 20, heartbeat: QUICK })
    await connection.start()
    await vi.waitFor(() => expect(connection.getState().kind).toBe('online'))
    await settle()

    desktop.asleep = true
    fake.offline = true
    await vi.waitFor(() =>
      expect(connection.getState()).toMatchObject({ kind: 'online', reconnecting: true }),
    )
    expect(connection.getState()).toMatchObject({ status: statusOf(0) })

    desktop.asleep = false
    fake.offline = false
    await vi.waitFor(() => expect(streams.length).toBeGreaterThan(1))
    await vi.waitFor(() =>
      expect(connection.getState()).toEqual({ kind: 'online', status: statusOf(1) }),
    )
    connection.stop()
  })

  it('shows the offline screen when the desktop is not back within the grace', async () => {
    const { fake, connection, desktop } = setup({
      beatMs: 20,
      heartbeat: { ...QUICK, graceMs: 200 },
    })
    await connection.start()
    await vi.waitFor(() => expect(connection.getState().kind).toBe('online'))
    await settle()

    desktop.asleep = true
    fake.offline = true
    await vi.waitFor(() => expect(connection.getState()).toMatchObject({ reconnecting: true }))
    await vi.waitFor(() => expect(connection.getState()).toEqual({ kind: 'offline' }))
    expect(store.has('pairing')).toBe(true)
  })

  it('reconnects when the stream went quiet but the desktop still answers', async () => {
    const { connection, streams, desktop } = setup({ beatMs: 20, heartbeat: QUICK })
    await connection.start()
    await vi.waitFor(() => expect(connection.getState().kind).toBe('online'))
    await settle()

    desktop.asleep = true
    await vi.waitFor(() => expect(connection.getState()).toMatchObject({ reconnecting: true }))
    desktop.asleep = false
    await vi.waitFor(() => expect(streams.length).toBeGreaterThan(1))
    await vi.waitFor(() =>
      expect(connection.getState()).toEqual({ kind: 'online', status: statusOf(1) }),
    )
    connection.stop()
  })

  it('never times out a desktop that sends no heartbeat', async () => {
    const { connection, streams } = setup({ heartbeat: QUICK })
    await connection.start()
    await vi.waitFor(() => expect(connection.getState().kind).toBe('online'))
    await new Promise((resolve) => setTimeout(resolve, QUICK.silenceMs * 2))
    expect(connection.getState()).toEqual({ kind: 'online', status: statusOf(0) })
    expect(streams).toHaveLength(1)
    connection.stop()
  })
})

describe('without a network the desktop can be on', () => {
  it('goes offline at once and tries nothing', async () => {
    const { fake, connection } = setup({ hasLan: async () => false })
    const seen: string[] = []
    connection.subscribe(() => seen.push(connection.getState().kind))
    await connection.start()
    expect(connection.getState()).toEqual({ kind: 'offline', noWifi: true })
    connection.resume()
    await settle()
    // Try again
    await connection.connect()
    expect(connection.getState()).toEqual({ kind: 'offline', noWifi: true })
    expect(new Set(seen)).toEqual(new Set(['offline']))
    expect(fake.requests).toHaveLength(0)
    expect(store.has('pairing')).toBe(true)
  })

  it('connects once the network is back', async () => {
    let lan = false
    const { connection } = setup({ hasLan: async () => lan })
    await connection.start()
    lan = true
    connection.resume()
    await vi.waitFor(() => expect(connection.getState().kind).toBe('online'))
    connection.stop()
  })

  it('connects as usual when the check fails', async () => {
    const { connection } = setup({ hasLan: () => Promise.reject(new Error('unavailable')) })
    await connection.start()
    await vi.waitFor(() => expect(connection.getState().kind).toBe('online'))
    connection.stop()
  })

  it('drops an online session whose network stays gone, not one that is soon back', async () => {
    let lan = true
    const { connection } = setup({ hasLan: async () => lan })
    await connection.start()
    await vi.waitFor(() => expect(connection.getState().kind).toBe('online'))

    lan = false
    connection.resume()
    await settle()
    lan = true
    connection.resume()
    await new Promise((resolve) => setTimeout(resolve, LAN_GONE * 2))
    expect(connection.getState().kind).toBe('online')

    lan = false
    connection.resume()
    await vi.waitFor(() => expect(connection.getState()).toEqual({ kind: 'offline', noWifi: true }))
  })

  it('tries anew when the network changes while connecting', async () => {
    const silent = [...PAIRING.addresses]
    const { connection } = setup({ silent })
    void connection.start()
    await vi.waitFor(() => expect(connection.getState().kind).toBe('connecting'))
    await settle()
    silent.splice(0)
    connection.resume()
    await vi.waitFor(() => expect(connection.getState().kind).toBe('online'))
    connection.stop()
  })

  it('says so when the network went while connecting', async () => {
    let lan = true
    const { connection } = setup({
      down: PAIRING.addresses,
      hasLan: async () => {
        const had = lan
        lan = false
        return had
      },
    })
    await connection.start()
    await vi.waitFor(() => expect(connection.getState()).toEqual({ kind: 'offline', noWifi: true }))
  })
})

describe('connection', () => {
  it('passes notify events on and offers the gateway and hello only while online', async () => {
    const { connection, streams } = setup()
    const seen: string[] = []
    connection.onNotify((data) => seen.push(data))
    await connection.start()
    await vi.waitFor(() => expect(streams).toHaveLength(1))
    expect(connection.gateway()).not.toBeNull()
    expect(connection.hello()).toEqual({ version: '1.0.0' })

    streams[0].send('event: notify\ndata: {"topics":["tree"]}\n\n')
    await vi.waitFor(() => expect(seen).toEqual(['{"topics":["tree"]}']))
    connection.stop()
    expect(connection.gateway()).toBeNull()
    expect(connection.hello()).toBeNull()
  })

  it('shows the Pair screen with nothing saved', async () => {
    store.clear()
    const { connection } = setup()
    await connection.start()
    expect(connection.getState()).toEqual({ kind: 'unpaired' })
  })

  it('goes online with the status and refetches it on a runner notify', async () => {
    const { connection, streams, statusRequests } = setup()
    await connection.start()
    await vi.waitFor(() =>
      expect(connection.getState()).toEqual({ kind: 'online', status: statusOf(0) }),
    )
    await vi.waitFor(() => expect(streams).toHaveLength(1))

    streams[0].send('event: notify\ndata: {"topics":["runner"]}\n\n')
    await vi.waitFor(() =>
      expect(connection.getState()).toEqual({ kind: 'online', status: statusOf(1) }),
    )
    expect(statusRequests()).toBe(2)
    connection.stop()
  })

  it('ignores a notify for another topic', async () => {
    const { connection, streams, statusRequests } = setup()
    await connection.start()
    await vi.waitFor(() => expect(streams).toHaveLength(1))
    await vi.waitFor(() => expect(statusRequests()).toBe(1))

    streams[0].send('event: notify\ndata: {"topics":["tree"]}\n\n')
    streams[0].send('event: notify\ndata: {"topics":["runner"]}\n\n')
    await vi.waitFor(() => expect(statusRequests()).toBe(2))
    await settle()
    expect(statusRequests()).toBe(2)
    connection.stop()
  })

  it('goes online through the address that answers and keeps it first', async () => {
    const { connection } = setup({ down: ['10.0.0.1'] })
    await connection.start()
    await vi.waitFor(() => expect(connection.getState().kind).toBe('online'))
    await vi.waitFor(() =>
      expect(JSON.parse(store.get('pairing')!).addresses).toEqual(['10.0.0.2', '10.0.0.1']),
    )
    connection.stop()
  })

  it('does not wait for a silent address once another answers, and drops its try', async () => {
    const { connection, dropped } = setup({ silent: ['10.0.0.1'] })
    await connection.start()
    await vi.waitFor(() => expect(connection.getState().kind).toBe('online'))
    expect(dropped).toEqual(['10.0.0.1'])
    expect(JSON.parse(store.get('pairing')!).addresses).toEqual(['10.0.0.2', '10.0.0.1'])
    connection.stop()
  })

  it('forgets a revoked pairing without waiting for a silent address', async () => {
    const { connection, dropped } = setup({
      silent: ['10.0.0.1'],
      routes: { 'GET /gateway/hello': () => failure(401, 'gateway_unauthorized') },
    })
    await connection.start()
    expect(connection.getState()).toEqual({ kind: 'repair', reason: 'revoked' })
    expect(dropped).toEqual(['10.0.0.1'])
  })

  it('drops every try when the user leaves while connecting', async () => {
    const { connection, dropped } = setup({ silent: PAIRING.addresses })
    const started = connection.start()
    await vi.waitFor(() => expect(connection.getState()).toEqual({ kind: 'connecting' }))
    connection.pairAgain()
    await started
    expect(dropped).toEqual(PAIRING.addresses)
    expect(connection.getState()).toEqual({ kind: 'unpaired' })
    expect(store.has('pairing')).toBe(true)
  })

  it('is offline when no address answers', async () => {
    const { connection } = setup({ down: PAIRING.addresses })
    await connection.start()
    expect(connection.getState()).toEqual({ kind: 'offline' })
    expect(store.has('pairing')).toBe(true)
  })

  it('forgets a revoked pairing', async () => {
    const { connection } = setup({
      routes: { 'GET /gateway/hello': () => failure(401, 'gateway_unauthorized') },
    })
    await connection.start()
    expect(connection.getState()).toEqual({ kind: 'repair', reason: 'revoked' })
    expect(store.has('pairing')).toBe(false)
  })

  it('forgets the pairing when the certificate changed', async () => {
    const connection = createConnection(() => async () => {
      throw Object.assign(new TypeError('pin'), { code: PIN_MISMATCH })
    })
    await connection.start()
    expect(connection.getState()).toEqual({ kind: 'repair', reason: 'cert_changed' })
    expect(store.has('pairing')).toBe(false)
  })

  it('goes online through another address despite a pin mismatch at one', async () => {
    const { connection } = setup({ mismatch: ['10.0.0.1'] })
    await connection.start()
    await vi.waitFor(() => expect(connection.getState().kind).toBe('online'))
    await vi.waitFor(() =>
      expect(JSON.parse(store.get('pairing')!).addresses).toEqual(['10.0.0.2', '10.0.0.1']),
    )
    connection.stop()
  })

  it('asks for a new pairing when no address answers and one served another cert', async () => {
    const { connection } = setup({ mismatch: ['10.0.0.1'], down: ['10.0.0.2'] })
    await connection.start()
    expect(connection.getState()).toEqual({ kind: 'repair', reason: 'cert_changed' })
    await vi.waitFor(() => expect(store.has('pairing')).toBe(false))
  })

  it('shows the status as unavailable when the backend does not answer', async () => {
    const { connection, streams } = setup({
      routes: { 'GET /backend/status': () => failure(503, 'gateway_service_unavailable') },
    })
    await connection.start()
    await vi.waitFor(() => expect(connection.getState()).toEqual({ kind: 'online', status: null }))
    expect(streams).toHaveLength(1)
    connection.stop()
  })

  it('resubscribes and refetches when the stream ends but the desktop answers', async () => {
    const { connection, streams, statusRequests } = setup()
    const seen: string[] = []
    connection.onNotify((data) => seen.push(data))
    await connection.start()
    await vi.waitFor(() => expect(streams).toHaveLength(1))
    await vi.waitFor(() => expect(connection.getState().kind).toBe('online'))

    streams[0].end()
    await vi.waitFor(() => expect(streams).toHaveLength(2))
    await vi.waitFor(() => expect(statusRequests()).toBe(2))
    // A notify missed while the stream was down: screens refetch everything.
    expect(seen).toEqual(['{}'])
    expect(connection.getState().kind).toBe('online')
    connection.stop()
  })

  it('goes offline once the resubscribes run out', async () => {
    const { connection, requestsTo } = setup({
      routes: { 'GET /database/events': () => failure(503, 'gateway_service_unavailable') },
    })
    await connection.start()
    await vi.waitFor(() => expect(connection.getState()).toEqual({ kind: 'offline' }))
    expect(requestsTo('/database/events')).toBe(4)
    expect(store.has('pairing')).toBe(true)
  })

  it('goes offline when the stream ends and the desktop is gone', async () => {
    const { fake, connection, streams } = setup()
    await connection.start()
    await vi.waitFor(() => expect(streams).toHaveLength(1))
    await vi.waitFor(() => expect(connection.getState().kind).toBe('online'))

    fake.offline = true
    streams[0].end()
    await vi.waitFor(() => expect(connection.getState()).toEqual({ kind: 'offline' }))
    expect(store.has('pairing')).toBe(true)
  })

  it('asks for a new pairing when the stream ends because the phone was removed', async () => {
    let revoked = false
    const { connection, streams } = setup({
      routes: {
        'GET /gateway/hello': () =>
          revoked ? failure(401, 'gateway_unauthorized') : json({ version: '1.0.0' }),
      },
    })
    await connection.start()
    await vi.waitFor(() => expect(streams).toHaveLength(1))

    revoked = true
    streams[0].end()
    await vi.waitFor(() =>
      expect(connection.getState()).toEqual({ kind: 'repair', reason: 'revoked' }),
    )
    await vi.waitFor(() => expect(store.has('pairing')).toBe(false))
  })
})
