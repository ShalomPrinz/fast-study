import type { PluginListenerHandle } from '@capacitor/core'
import type { Installer } from './gateway'
import type { UploadTransport } from './gateway'
import { ensureLocalNetwork } from './localNetwork'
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

function bytesOf(base64: string): Uint8Array<ArrayBuffer> {
  const text = atob(base64)
  const bytes = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i)
  return bytes
}

// An `Accept: image/*` or `application/pdf` request asks the plugin for its body as base64, decoded
// here to bytes.
function isBinary(request: Request): boolean {
  return /^(image\/|application\/pdf)/.test(request.headers.get('Accept') ?? '')
}

export function createPinnedFetch(pin: string): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init)
    request.signal.throwIfAborted()
    await ensureLocalNetwork()
    const headers = Object.fromEntries(request.headers)
    if (request.headers.get('Accept')?.includes('text/event-stream')) {
      return stream(request, headers, pin)
    }
    const body =
      request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.text()
    const binary = isBinary(request)
    let res: NativeResponse
    try {
      res = await Companion.request({
        url: request.url,
        method: request.method,
        headers,
        body,
        pin,
        ...(binary && { binary }),
      })
    } catch (err) {
      throw transportError(err)
    }
    if (binary && res.status >= 200 && res.status < 300) {
      return new Response(bytesOf(res.body), { status: res.status, headers: res.headers })
    }
    return responseOf(res)
  }
}

// The APK install over the same pin: the plugin downloads it natively, so its bytes never cross the
// bridge. A transport failure rejects like a request's.
export function createPinnedInstaller(pin: string): Installer {
  return async (url, headers) => {
    try {
      await ensureLocalNetwork()
      return await Companion.installApk({ url, headers, pin })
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

// An upload of a shared or picked file over the native plugin, its body streamed natively from the
// file; `onProgress` gets the bytes sent so far, and an aborted `signal` cancels it.
export function createPinnedUpload(pin: string): UploadTransport {
  return async ({ url, method, headers, file, onProgress, signal }) => {
    signal?.throwIfAborted()
    const id = crypto.randomUUID()
    const handle = Companion.addListener('uploadProgress', (data) => {
      if (data.id === id) onProgress?.(data.sent)
    })
    const onAbort = () => void Companion.cancelUpload({ id }).catch(() => {})
    signal?.addEventListener('abort', onAbort)
    try {
      await ensureLocalNetwork()
      await handle
      const res = await Companion.upload({
        id,
        fileId: file.id,
        url,
        method,
        headers,
        pin,
      })
      return responseOf(res)
    } catch (err) {
      if (signal?.aborted) throw signal.reason
      throw transportError(err)
    } finally {
      signal?.removeEventListener('abort', onAbort)
      void handle.then((h) => h.remove())
    }
  }
}
