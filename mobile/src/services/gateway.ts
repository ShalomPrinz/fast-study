import type { ErrorParams } from '@/types'
import type { JobStep, UploadJob, UploadJobStart } from './native'

// The single boundary to the desktop's gateway: every request and stream the app makes goes through
// here. Routes follow electron/gateway/ — see docs/GATEWAY.md.

// The per-device token rides in this header as `Bearer <token>`; kept in step with the gateway.
export const AUTH_HEADER = 'Authorization'
// The gateway's own route, behind no service: answers while the desktop is up and the token good.
export const HEALTH_PATH = '/gateway/hello'
// The APK the desktop bundles, at its own version; 404 `gateway_app_unavailable` when it has none.
export const APP_APK_PATH = '/gateway/app.apk'
export const APK_TYPE = 'application/vnd.android.package-archive'
export const GATEWAY_APP_UNAVAILABLE = 'gateway_app_unavailable'

// Client-side codes, beside whatever `code` the gateway reports in a failure body.
export const GATEWAY_OFFLINE = 'gateway_offline'
export const GATEWAY_UNAUTHORIZED = 'gateway_unauthorized'
export const GATEWAY_BAD_RESPONSE = 'gateway_bad_response'
export const GATEWAY_CERT_CHANGED = 'gateway_cert_changed'
export const GATEWAY_LOCAL_NETWORK_DENIED = 'gateway_local_network_denied'

// The `code` a pinned transport puts on its rejection when the server's cert is not the paired one.
export const PIN_MISMATCH = 'pin_mismatch'
// The same for a refused local-network permission (Android 17+).
export const LOCAL_NETWORK_DENIED = 'local_network_denied'

// The desktop cannot be reached or will not serve this phone, whatever was asked of it.
export const SESSION_ENDING: readonly string[] = [
  GATEWAY_OFFLINE,
  GATEWAY_UNAUTHORIZED,
  GATEWAY_CERT_CHANGED,
  GATEWAY_LOCAL_NETWORK_DENIED,
]

export class GatewayError extends Error {
  readonly code: string
  readonly params: ErrorParams

  constructor(message: string, code: string, params: ErrorParams = {}) {
    super(message)
    this.name = 'GatewayError'
    this.code = code
    this.params = params
  }
}

// One server-sent event; `data` is the raw payload, multi-line data joined with `\n`.
export interface GatewayEvent {
  event: string
  data: string
  id?: string
}

// `GET /gateway/hello`'s body: the desktop's version and window language ('he', 'en' or null).
export interface Hello {
  version?: unknown
  language?: unknown
}

// `installing`: Android's install screen is up; `permission_needed`: the app was sent to the
// "install unknown apps" setting first, so nothing was installed yet.
export type InstallOutcome = 'installing' | 'permission_needed'

// A non-2xx comes back as its status and text body, like any request; a 2xx carries `outcome`.
export interface InstallResponse {
  status: number
  headers?: Record<string, string>
  body?: string
  outcome?: InstallOutcome
}

// Downloads an APK and hands it to Android's installer; the app's is createPinnedInstaller.
export type Installer = (url: string, headers: Record<string, string>) => Promise<InstallResponse>
// One request of an upload, run natively so it outlives the app: a shared or picked file as the body,
// sent as `type` (the page never holds its bytes), a JSON body, or none.
export interface UploadStep {
  method: 'PUT' | 'POST'
  path: string
  file?: { id: string }
  type?: string
  json?: unknown
  // A failure is ignored; `always` runs after an earlier failure or a cancel too.
  optional?: boolean
  always?: boolean
}

// Starts an upload job of wire steps natively; rejects like `fetch` when it cannot start. The app's is
// createPinnedUpload.
export type UploadTransport = (job: UploadJobStart) => Promise<void>

export interface GatewayOptions {
  baseUrl: string
  token: string
  fetch?: typeof fetch
  install?: Installer
  // Without one, `startUpload` fails as offline: a browser cannot read a phone's file.
  upload?: UploadTransport
}

export interface Gateway {
  get<T>(path: string): Promise<T>
  post<T>(path: string, body?: unknown): Promise<T>
  // A request with no body to send, whose answer's body is not read.
  send(method: 'PUT' | 'DELETE', path: string): Promise<void>
  // A 2xx body as bytes, asked for as `type` (`Accept`), e.g. `application/pdf`.
  blob(path: string, type: string): Promise<Blob>
  // Resolves when the stream ends or `signal` aborts; `onOpen` runs once a 2xx head is in.
  // EventSource cannot send the auth header.
  events(
    path: string,
    onEvent: (event: GatewayEvent) => void,
    signal?: AbortSignal,
    onOpen?: () => void,
  ): Promise<void>
  // Resolves on any 2xx with the hello body (`{}` when it is not a JSON object); aborting `signal`
  // drops the request and rejects with its reason.
  health(signal?: AbortSignal): Promise<Hello>
  // Downloads `/gateway/app.apk` and opens the installer; no installer is GATEWAY_APP_UNAVAILABLE.
  installApp(): Promise<InstallOutcome>
  // Hands an upload's steps, with their URLs and auth, to the native transport; resolves once it runs.
  startUpload(job: Omit<UploadJobStart, 'steps'> & { steps: UploadStep[] }): Promise<void>
}

// A non-2xx body as every service sends it (docs/ERROR-CODES.md, "The wire"): `error` is the prose.
interface FailureBody {
  error?: unknown
  code?: unknown
  params?: unknown
}

// A failure body as the services report it; anything else falls back to the status.
async function failureOf(res: Response): Promise<GatewayError> {
  if (res.status === 401) {
    return new GatewayError('Gateway rejected the device token', GATEWAY_UNAUTHORIZED)
  }
  let body: FailureBody | null = null
  try {
    body = (await res.json()) as FailureBody
  } catch {
    // not JSON: falls through to the status
  }
  if (body && typeof body.code === 'string') {
    const message = typeof body.error === 'string' && body.error ? body.error : `HTTP ${res.status}`
    const params =
      body.params && typeof body.params === 'object' ? (body.params as ErrorParams) : {}
    return new GatewayError(message, body.code, params)
  }
  return new GatewayError(`HTTP ${res.status}`, GATEWAY_BAD_RESPONSE, { status: res.status })
}

// A 2xx body: JSON, or `undefined` when empty (a 204).
async function jsonOf<T>(res: Response): Promise<T> {
  const text = await res.text()
  if (!text) return undefined as T
  try {
    return JSON.parse(text) as T
  } catch {
    throw new GatewayError('Gateway sent a body that is not JSON', GATEWAY_BAD_RESPONSE, {
      status: res.status,
    })
  }
}

// Feeds decoded text into SSE lines and dispatches each event at its blank line (the WHATWG rules,
// minus `retry`). A trailing `\r` waits for the next chunk, since it may be half of `\r\n`.
function sseParser(onEvent: (event: GatewayEvent) => void) {
  let buffer = ''
  let data: string[] = []
  let event = ''
  let id: string | undefined

  function line(text: string) {
    if (text === '') {
      if (data.length) onEvent({ event: event || 'message', data: data.join('\n'), id })
      data = []
      event = ''
      return
    }
    if (text.startsWith(':')) return
    const colon = text.indexOf(':')
    const field = colon === -1 ? text : text.slice(0, colon)
    let value = colon === -1 ? '' : text.slice(colon + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'data') data.push(value)
    else if (field === 'event') event = value
    else if (field === 'id') id = value
  }

  return (chunk: string) => {
    buffer += chunk
    for (;;) {
      const end = buffer.search(/\r\n|\r|\n/)
      if (end === -1) return
      if (buffer[end] === '\r' && end === buffer.length - 1) return
      const width = buffer.startsWith('\r\n', end) ? 2 : 1
      line(buffer.slice(0, end))
      buffer = buffer.slice(end + width)
    }
  }
}

// A failed upload job as the error its failing request would have thrown: its answer, else its transport code.
export function jobFailure({
  answer,
  code,
}: Pick<UploadJob, 'answer' | 'code'>): Promise<GatewayError> {
  if (answer && answer.status >= 200 && answer.status <= 599) {
    return failureOf(new Response(answer.body || null, { status: answer.status }))
  }
  return Promise.resolve(uploadFailure({ code }))
}

// The phone's own upload refusals, kept rather than read as an unreachable desktop: a file it cannot
// read any more, or Android refusing or ending the upload service (UploadService.java).
export const PHONE_UPLOAD_CODES: readonly string[] = [
  'file_unknown',
  'file_unreadable',
  'upload_start_failed',
  'upload_not_allowed',
  'upload_time_limit',
]

function uploadFailure(err: unknown): GatewayError {
  const code = (err as { code?: unknown } | null)?.code
  if (typeof code === 'string' && PHONE_UPLOAD_CODES.includes(code)) {
    return new GatewayError('The phone could not upload', code)
  }
  return transportFailure(err)
}

// A transport rejection: a pin mismatch is a changed cert, anything else unreachable.
function transportFailure(err: unknown): GatewayError {
  if ((err as { code?: unknown } | null)?.code === PIN_MISMATCH) {
    return new GatewayError('Gateway certificate is not the paired one', GATEWAY_CERT_CHANGED)
  }
  if ((err as { code?: unknown } | null)?.code === LOCAL_NETWORK_DENIED) {
    return new GatewayError('Local network permission refused', GATEWAY_LOCAL_NETWORK_DENIED)
  }
  return new GatewayError('Gateway unreachable', GATEWAY_OFFLINE, { detail: String(err) })
}

export function createGateway({
  baseUrl,
  token,
  fetch: fetchImpl,
  install,
  upload: uploadImpl,
}: GatewayOptions): Gateway {
  const root = baseUrl.replace(/\/+$/, '')
  // Called through a wrapper so a browser's fetch keeps its `this`.
  const doFetch = fetchImpl ?? ((input, init) => fetch(input, init))

  // Any abort, whatever its reason (`abort(reason)`, `AbortSignal.timeout()`), is the caller's own.
  async function answered(send: () => Promise<Response>, signal?: AbortSignal | null) {
    let res: Response
    try {
      res = await send()
    } catch (err) {
      if (signal?.aborted) throw err
      throw transportFailure(err)
    }
    if (!res.ok) throw await failureOf(res)
    return res
  }

  function request(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers)
    headers.set(AUTH_HEADER, `Bearer ${token}`)
    return answered(() => doFetch(`${root}${path}`, { ...init, headers }), init.signal)
  }

  return {
    async get<T>(path: string) {
      return jsonOf<T>(await request(path, { headers: { Accept: 'application/json' } }))
    },

    async post<T>(path: string, body?: unknown) {
      const res = await request(path, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      return jsonOf<T>(res)
    },

    async send(method, path) {
      await request(path, { method })
    },

    async blob(path: string, type: string) {
      return (await request(path, { headers: { Accept: type } })).blob()
    },

    async events(path, onEvent, signal, onOpen) {
      const feed = sseParser(onEvent)
      try {
        const res = await request(path, { headers: { Accept: 'text/event-stream' }, signal })
        onOpen?.()
        if (!res.body) return
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
        for (;;) {
          const { done, value } = await reader.read()
          if (done) return
          feed(value)
        }
      } catch (err) {
        if (signal?.aborted) return
        if (err instanceof GatewayError) throw err
        throw new GatewayError('Gateway stream broke', GATEWAY_OFFLINE, { detail: String(err) })
      }
    },

    // Any 2xx is up; a body that is not a JSON object reads as an empty hello.
    async health(signal) {
      const res = await request(HEALTH_PATH, { signal })
      try {
        const body: unknown = JSON.parse(await res.text())
        return body && typeof body === 'object' ? (body as Hello) : {}
      } catch {
        return {}
      }
    },

    async installApp() {
      if (!install) {
        throw new GatewayError('No installer on this platform', GATEWAY_APP_UNAVAILABLE)
      }
      let res: InstallResponse
      try {
        res = await install(`${root}${APP_APK_PATH}`, {
          [AUTH_HEADER]: `Bearer ${token}`,
          Accept: APK_TYPE,
        })
      } catch (err) {
        throw transportFailure(err)
      }
      if (res.status < 200 || res.status >= 300) {
        throw await failureOf(
          new Response(res.body ?? '', { status: res.status, headers: res.headers }),
        )
      }
      return res.outcome ?? 'installing'
    },

    async startUpload({ steps, ...job }) {
      if (!uploadImpl) throw transportFailure(new TypeError('No file transport'))
      const wire = steps.map(({ method, path, file, type, json, optional, always }): JobStep => {
        const headers: Record<string, string> = {
          [AUTH_HEADER]: `Bearer ${token}`,
          Accept: 'application/json',
        }
        const step: JobStep = { url: `${root}${path}`, method, headers, optional, always }
        if (file) {
          headers['Content-Type'] = type ?? 'application/octet-stream'
          step.fileId = file.id
        } else if (json !== undefined) {
          headers['Content-Type'] = 'application/json'
          step.body = JSON.stringify(json)
        }
        return step
      })
      try {
        await uploadImpl({ ...job, steps: wire })
      } catch (err) {
        throw uploadFailure(err)
      }
    },
  }
}
