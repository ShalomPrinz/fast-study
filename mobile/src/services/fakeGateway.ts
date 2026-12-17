// An in-memory stand-in for the desktop's gateway: a `fetch` served from a route table, for tests
// and for running the UI with no desktop. Never imported by the shipped app.
import { AUTH_HEADER } from './gateway'

export type FakeRoute = (request: Request) => Response | Promise<Response>

export interface FakeGatewayOptions {
  // Keyed `METHOD /path`, e.g. `GET /gateway/hello`.
  routes: Record<string, FakeRoute>
  // A request without `Bearer <token>` gets a 401; unset accepts any.
  token?: string
}

export interface FakeGateway {
  fetch: typeof fetch
  // Every request served, in order, for asserting headers and bodies.
  requests: Request[]
  // While true, every call fails the way a fetch to an unreachable host does.
  offline: boolean
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

// A failure body exactly as the services report one: `{ error, code, params }`, `error` the prose.
export function failure(status: number, code: string, params = {}, error = code): Response {
  return json({ error, code, params }, status)
}

// The gateway's `heartbeat` event as it sends one on every phone stream, every 15 s.
export const HEARTBEAT_FRAME = 'event: heartbeat\ndata: {}\n\n'

// An SSE response that sends each chunk as its own read, so tests can split events anywhere. With
// `openUntil` the stream stays open and breaks the way a real one does when that signal aborts.
export function sse(chunks: string[], openUntil?: AbortSignal): Response {
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      if (!openUntil) return controller.close()
      openUntil.addEventListener('abort', () => controller.error(openUntil.reason))
    },
  })
  return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
}

export function createFakeGateway({ routes, token }: FakeGatewayOptions): FakeGateway {
  const fake: FakeGateway = {
    requests: [],
    offline: false,
    fetch: async (input, init) => {
      const request = new Request(input, init)
      if (fake.offline) throw new TypeError('Failed to fetch')
      request.signal.throwIfAborted()
      fake.requests.push(request)
      if (token !== undefined && request.headers.get(AUTH_HEADER) !== `Bearer ${token}`) {
        return failure(401, 'unauthorized')
      }
      const route = routes[`${request.method} ${new URL(request.url).pathname}`]
      return route ? route(request) : failure(404, 'not_found')
    },
  }
  return fake
}
