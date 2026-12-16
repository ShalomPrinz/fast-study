import type { PluginListenerHandle } from '@capacitor/core'
import { Companion, type NativeResponse } from './native'

// A `fetch` over the native plugin, trusting only the cert whose SHA-256 is `pin`. A transport
// failure rejects with a TypeError carrying the native `code`.

// Native streams outlive a WebView reload, so this page closes any left before it opens its first.
let leftoversClosed: Promise<void> | null = null
function closeLeftovers(): Promise<void> {
  return (leftoversClosed ??= Companion.closeAllStreams().catch(() => {}))
}

function transportError(err: unknown): TypeError {
  const { message, code } = (err ?? {}) as { message?: unknown; code?: unknown }
  return Object.assign(new TypeError(typeof message === 'string' ? message : 'Network error'), {
    code,
  })
}

// Response refuses a body on these statuses.
function responseOf({ status, headers, body }: Omit<NativeResponse, 'body'> & { body?: string }) {
  const empty = status === 204 || status === 205 || status === 304
  return new Response(empty ? null : (body ?? ''), { status, headers })
}

export function createPinnedFetch(pin: string): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init)
    request.signal.throwIfAborted()
    const headers = Object.fromEntries(request.headers)
    if (request.headers.get('Accept')?.includes('text/event-stream')) {
      return stream(request, headers, pin)
    }
    const body =
      request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.text()
    try {
      return responseOf(
        await Companion.request({ url: request.url, method: request.method, headers, body, pin }),
      )
    } catch (err) {
      throw transportError(err)
    }
  }
}

// A streamed response: the body is fed by the plugin's events and closed natively when the request's
// signal aborts or the reader cancels.
async function stream(
  request: Request,
  headers: Record<string, string>,
  pin: string,
): Promise<Response> {
  const id = crypto.randomUUID()
  const encoder = new TextEncoder()
  const handles: Promise<PluginListenerHandle>[] = []
  let controller!: ReadableStreamDefaultController<Uint8Array>
  let finished = false

  function finish() {
    if (finished) return false
    finished = true
    request.signal.removeEventListener('abort', onAbort)
    for (const handle of handles) void handle.then((h) => h.remove())
    return true
  }
  function close() {
    if (finish()) void Companion.closeStream({ id }).catch(() => {})
  }
  function onAbort() {
    close()
    try {
      controller.error(request.signal.reason)
    } catch {
      // already closed
    }
  }

  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c
    },
    cancel: close,
  })
  handles.push(
    Companion.addListener('streamData', (data) => {
      if (data.id === id && !finished) controller.enqueue(encoder.encode(data.chunk))
    }),
    Companion.addListener('streamEnd', (end) => {
      if (end.id !== id || !finish()) return
      if (end.error !== undefined)
        controller.error(transportError({ message: end.error, code: end.code }))
      else controller.close()
    }),
  )
  request.signal.addEventListener('abort', onAbort)
  await Promise.all([...handles, closeLeftovers()])

  let head: Awaited<ReturnType<typeof Companion.openStream>>
  try {
    request.signal.throwIfAborted()
    head = await Companion.openStream({ id, url: request.url, headers, pin })
  } catch (err) {
    finish()
    if (request.signal.aborted) throw request.signal.reason
    throw transportError(err)
  }
  if (head.status < 200 || head.status >= 300) {
    finish()
    return responseOf(head)
  }
  return new Response(body, { status: head.status, headers: head.headers })
}
