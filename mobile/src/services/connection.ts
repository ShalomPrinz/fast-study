import { useSyncExternalStore } from 'react'
import {
  createGateway,
  GATEWAY_CERT_CHANGED,
  GATEWAY_LOCAL_NETWORK_DENIED,
  GATEWAY_OFFLINE,
  GATEWAY_UNAUTHORIZED,
  GatewayError,
  SESSION_ENDING,
  type Gateway,
  type Hello,
  type Installer,
  type UploadTransport,
} from './gateway'
import {
  baseUrlOf,
  forgetPairing,
  loadPairing,
  savePairing,
  type FetchFor,
  type Pairing,
} from './pairing'

// The phone's link to the paired desktop: which screen shows, and the backend status while online.
// Status is fetched on connect, on each database notify that touches the runner, and on each resubscribe.

export const STATUS_PATH = '/backend/status'
export const EVENTS_PATH = '/database/events'

// Waits before each resubscribe after the events stream ends with the desktop still up; a backoff.
export const RESUBSCRIBE_DELAYS_MS = [1000, 3000, 10000]
export const STABLE_STREAM_MS = 60_000

// The gateway sends this named event every 15 s on each stream. Once one arrives, a silence of two
// beats means the desktop is gone (asleep, off the network): "Reconnecting" on Settings first, then the
// offline screen if no stream opens again within the grace. Hellos retry on `retryMs` meanwhile.
export const HEARTBEAT_EVENT = 'heartbeat'
export interface HeartbeatTiming {
  silenceMs: number
  graceMs: number
  retryMs: number
}
export const HEARTBEAT_TIMING: HeartbeatTiming = {
  silenceMs: 30_000,
  graceMs: 60_000,
  retryMs: 5_000,
}

// How long an online phone may be without a network the desktop can be on: past a brief Wi-Fi drop.
export const LAN_GONE_MS = 5_000

// The fields of the backend's `GET /status` the app reads, as they arrive (snake_case).
export interface WireInFlight {
  course: string
  lecture: string
  kind: string
  step: string
  started_at: string
  // `assignment_file` entries only: the file, beside its assignment in `lecture`.
  file?: string
}

export interface WireStatus {
  runner: { running: boolean; total: number; done: number }
  in_flight: WireInFlight[]
  queue: unknown[]
}

export type RepairReason = 'revoked' | 'cert_changed'

export type ConnectionState =
  | { kind: 'loading' }
  | { kind: 'unpaired' }
  | { kind: 'repair'; reason: RepairReason }
  | { kind: 'connecting' }
  // `status` is null while the gateway answers but the backend does not (e.g. 503); `reconnecting`
  // while the heartbeat is missed and the grace has not run out.
  | { kind: 'online'; status: WireStatus | null; reconnecting?: true }
  // `noWifi` when the phone has no network the desktop can be on, so nothing was tried.
  | { kind: 'offline'; noWifi?: true }
  // Android 17+: the local-network permission is refused, so no request can leave the phone.
  | { kind: 'local_network_denied' }

export interface Connection {
  getState(): ConnectionState
  subscribe(listener: () => void): () => void
  // Loads the saved pairing and connects, or shows the Pair screen.
  start(): Promise<void>
  connect(): Promise<void>
  // A fresh pairing from the Pair screen.
  paired(pairing: Pairing): Promise<void>
  // Back to the Pair screen, keeping the saved pairing until a new one replaces it.
  pairAgain(): void
  unpair(): Promise<void>
  // The app returned to the foreground or the phone's network changed: one reconnect from offline or a
  // refused permission; while online, offline once the phone has had no network for the desktop a while.
  resume(): void
  stop(): void
  // The gateway while online, else null; for screens that read beyond the status.
  gateway(): Gateway | null
  // The hello that opened this online session, else null.
  hello(): Hello | null
  // Each database `notify` event's raw data while online.
  onNotify(listener: (data: string) => void): () => void
}

// The database's notify topics (database/docs/EVENTS.md); none, or one this list lacks, means everything.
const KNOWN_TOPICS = ['runner', 'tree', 'settings', 'drive']

export function touches(data: string, wanted: string): boolean {
  let topics: unknown
  try {
    topics = (JSON.parse(data) as { topics?: unknown } | null)?.topics
  } catch {
    return true
  }
  if (!Array.isArray(topics) || topics.length === 0) return true
  return topics.some((topic) => topic === wanted || !KNOWN_TOPICS.includes(topic))
}

export const touchesRunner = (data: string) => touches(data, 'runner')

// Failures that end the session; other `/backend/status` failures are the backend's, shown inline.
function endsSession(err: unknown): boolean {
  return !(err instanceof GatewayError) || SESSION_ENDING.includes(err.code)
}

export function createConnection(
  fetchFor: FetchFor,
  resubscribeDelays: number[] = RESUBSCRIBE_DELAYS_MS,
  heartbeat: HeartbeatTiming = HEARTBEAT_TIMING,
  // The file transport for the paired cert; none means uploads fail as offline.
  uploadFor?: (fingerprint: string) => UploadTransport,
  // The APK installer for one pinned cert; none leaves `installApp` unavailable (a browser, tests).
  installerFor?: (fingerprint: string) => Installer,
  // Whether the phone has a network the desktop can be on; one that fails counts as yes.
  hasLan: () => Promise<boolean> = async () => true,
  lanGoneMs: number = LAN_GONE_MS,
): Connection {
  let state: ConnectionState = { kind: 'loading' }
  const listeners = new Set<() => void>()
  const notifyListeners = new Set<(data: string) => void>()
  let pairing: Pairing | null = null
  // Bumped whenever the current attempt ends, so a late answer from an older one is dropped.
  let session = 0
  // The hellos of the connect under way.
  let search: AbortController | null = null
  let stream: AbortController | null = null
  let current: Gateway | null = null
  let currentHello: Hello | null = null
  let resubscribe: ReturnType<typeof setTimeout> | undefined
  let silence: ReturnType<typeof setTimeout> | undefined
  let grace: ReturnType<typeof setTimeout> | undefined
  let lanGone: ReturnType<typeof setTimeout> | undefined

  function set(next: ConnectionState) {
    state = next
    for (const listener of listeners) listener()
  }

  function end() {
    session++
    search?.abort()
    search = null
    stream?.abort()
    stream = null
    current = null
    currentHello = null
    clearTimeout(resubscribe)
    clearTimeout(silence)
    clearTimeout(grace)
    clearTimeout(lanGone)
  }

  const onLan = () => hasLan().catch(() => true)

  async function goOffline() {
    end()
    const id = session
    const lan = await onLan()
    if (id === session) set(lan ? { kind: 'offline' } : { kind: 'offline', noWifi: true })
  }

  function gatewayAt(saved: Pairing, address: string): Gateway {
    return createGateway({
      baseUrl: baseUrlOf(address, saved.port),
      token: saved.token,
      fetch: fetchFor(saved.fingerprint),
      install: installerFor?.(saved.fingerprint),
      upload: uploadFor?.(saved.fingerprint),
    })
  }

  async function repair(reason: RepairReason) {
    end()
    pairing = null
    set({ kind: 'repair', reason })
    await forgetPairing().catch(() => {})
  }

  // A revoked token ends the pairing. One address serving another cert proves nothing, so a changed
  // certificate retries every address (connect); anything else is offline.
  async function fail(err: unknown, id: number) {
    if (id !== session) return
    const code = err instanceof GatewayError ? err.code : null
    if (code === GATEWAY_UNAUTHORIZED) return repair('revoked')
    if (code === GATEWAY_CERT_CHANGED) return connection.connect()
    if (code !== GATEWAY_LOCAL_NETWORK_DENIED) return goOffline()
    end()
    set({ kind: 'local_network_denied' })
  }

  // Subscribes before the first fetch so no change between the two is missed.
  function online(gateway: Gateway, hello: Hello, id: number) {
    current = gateway
    currentHello = hello
    let fetching = false
    let again = false
    // Resubscribes since a stream last stayed open STABLE_STREAM_MS, so one that drops at once can't loop.
    let tries = 0
    let openedAt = 0
    // A desktop without heartbeats (an older gateway) is never timed out: silence counts once one came.
    let beating = false
    let reconnecting = false
    let status: WireStatus | null = null

    function show() {
      if (id !== session) return
      set(
        reconnecting ? { kind: 'online', status, reconnecting: true } : { kind: 'online', status },
      )
    }

    function heard() {
      clearTimeout(silence)
      if (beating) silence = setTimeout(missed, heartbeat.silenceMs)
    }

    // The stream went quiet: drop it and look again; ended() retries until the grace runs out.
    function missed() {
      if (id !== session) return
      if (!reconnecting) {
        reconnecting = true
        show()
        grace = setTimeout(() => {
          if (id === session) void goOffline()
        }, heartbeat.graceMs)
      }
      stream?.abort()
    }

    // The desktop is back once a reopened stream carries an event, not when it merely opens.
    function recovered() {
      if (!reconnecting) return
      reconnecting = false
      clearTimeout(grace)
      show()
      void refresh()
      caughtUp()
    }

    // A notify sent while no stream was open is lost: every topic may have changed.
    function caughtUp() {
      for (const listener of notifyListeners) listener('{}')
    }

    async function refresh() {
      if (fetching) {
        again = true
        return
      }
      fetching = true
      try {
        do {
          again = false
          let next: WireStatus | null
          try {
            next = await gateway.get<WireStatus>(STATUS_PATH)
          } catch (err) {
            // While reconnecting, an unreachable desktop is the grace's to judge.
            if (reconnecting && err instanceof GatewayError && err.code === GATEWAY_OFFLINE) return
            if (endsSession(err)) return await fail(err, id)
            next = null
          }
          if (id !== session) return
          status = next
          show()
        } while (again)
      } finally {
        fetching = false
      }
    }

    function subscribe() {
      const controller = new AbortController()
      stream = controller
      void gateway
        .events(
          EVENTS_PATH,
          (event) => {
            if (event.event === HEARTBEAT_EVENT) beating = true
            heard()
            recovered()
            if (event.event !== 'notify') return
            for (const listener of notifyListeners) listener(event.data)
            if (touchesRunner(event.data)) void refresh()
          },
          controller.signal,
          () => {
            openedAt = Date.now()
            heard()
          },
        )
        .then(ended, (err: unknown) =>
          err instanceof GatewayError &&
          (err.code === GATEWAY_UNAUTHORIZED ||
            err.code === GATEWAY_CERT_CHANGED ||
            err.code === GATEWAY_LOCAL_NETWORK_DENIED)
            ? fail(err, id)
            : ended(),
        )
    }

    // A stream that ends or breaks says nothing of why. A hello tells a revoked phone or closed app
    // from a restarted database, which gets a few resubscribes before the offline screen.
    async function ended() {
      if (id !== session) return
      clearTimeout(silence)
      try {
        await gateway.health()
      } catch (err) {
        if (id !== session) return
        if (reconnecting && err instanceof GatewayError && err.code === GATEWAY_OFFLINE) {
          resubscribe = setTimeout(() => void ended(), heartbeat.retryMs)
          return
        }
        return fail(err, id)
      }
      if (id !== session) return
      if (reconnecting) {
        resubscribe = setTimeout(() => {
          if (id === session) subscribe()
        }, heartbeat.retryMs)
        return
      }
      if (openedAt && Date.now() - openedAt >= STABLE_STREAM_MS) tries = 0
      openedAt = 0
      if (tries >= resubscribeDelays.length) return goOffline()
      resubscribe = setTimeout(() => {
        if (id !== session) return
        subscribe()
        void refresh()
        caughtUp()
      }, resubscribeDelays[tries++])
    }

    subscribe()
    void refresh()
  }

  const connection: Connection = {
    getState: () => state,

    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },

    async start() {
      end()
      const id = session
      let saved: Pairing | null = null
      try {
        saved = await loadPairing()
      } catch {
        // no native storage (a browser): nothing is paired
      }
      if (id !== session) return
      pairing = saved
      await connection.connect()
    },

    // With no network for the desktop, offline at once. Else every saved address at once: the first to answer, with a hello or a refusal, decides. The
    // cert changed only when none answered and one served another: the rest may be off this network.
    async connect() {
      end()
      const saved = pairing
      if (!saved) return set({ kind: 'unpaired' })
      const id = session
      const lan = await onLan()
      if (id !== session) return
      if (!lan) return set({ kind: 'offline', noWifi: true })
      const tries = new AbortController()
      search = tries
      set({ kind: 'connecting' })
      let certChanged = false
      const answer = await Promise.any(
        saved.addresses.map(async (address) => {
          const gateway = gatewayAt(saved, address)
          try {
            return { address, gateway, hello: await gateway.health(tries.signal) }
          } catch (err) {
            const code = err instanceof GatewayError ? err.code : null
            if (code !== GATEWAY_OFFLINE && code !== GATEWAY_CERT_CHANGED) return { err }
            certChanged ||= code === GATEWAY_CERT_CHANGED
            throw err
          }
        }),
      ).catch(() => null)
      if (id !== session) return
      tries.abort()
      if (!answer) {
        if (certChanged) return repair('cert_changed')
        return goOffline()
      }
      if ('err' in answer) return fail(answer.err, id)
      const { address, gateway, hello } = answer
      if (address !== saved.addresses[0]) {
        pairing = {
          ...saved,
          addresses: [address, ...saved.addresses.filter((a) => a !== address)],
        }
        void savePairing(pairing).catch(() => {})
      }
      online(gateway, hello, id)
    },

    async paired(next) {
      pairing = next
      await connection.connect()
    },

    pairAgain() {
      end()
      set({ kind: 'unpaired' })
    },

    async unpair() {
      end()
      pairing = null
      set({ kind: 'unpaired' })
      await forgetPairing().catch(() => {})
    },

    resume() {
      if (state.kind === 'offline' || state.kind === 'local_network_denied')
        void connection.connect()
      if (state.kind !== 'online') return
      const id = session
      clearTimeout(lanGone)
      lanGone = setTimeout(async () => {
        if (!(await onLan()) && id === session) void goOffline()
      }, lanGoneMs)
    },

    stop: end,

    gateway: () => current,

    hello: () => currentHello,

    onNotify(listener) {
      notifyListeners.add(listener)
      return () => notifyListeners.delete(listener)
    },
  }
  return connection
}

export function useConnectionState(connection: Connection): ConnectionState {
  return useSyncExternalStore(connection.subscribe, connection.getState)
}
