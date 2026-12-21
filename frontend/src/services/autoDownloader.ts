import type { Client } from '@/services/http'
import { createClient, failureError, hasNoBody, RequestError } from '@/services/http'
import { AUTO_DOWNLOADER_URL, withSecretParam } from '@/services/runtime'
import type { Kind, ToolReport } from '@/types'
import { path } from '@/shared/utils/url'
import type { ErrorParams, ServiceFailure } from '@/shared/i18n/serviceErrors'

// Feature-local boundary for the auto-downloader service (Moodle discovery and capture).
const autoDownloader = createClient(AUTO_DOWNLOADER_URL, 'auto-downloader service')

// Where a login stands, as the service pushes it: `pending` is the whole run, window open through verification.
export type AuthPhase = 'idle' | 'pending' | 'connected' | 'unverified'

// The last failed login attempt, cleared by the next connect or disconnect.
export interface AuthError {
  code: string
  params?: ErrorParams | null
}

export interface AuthStatus {
  connected: boolean
  expired: boolean
  // Only on a pushed state; a `/auth/status` read carries neither.
  phase?: AuthPhase
  error?: AuthError
  // No university is configured in the auto-downloader, so there is no account to connect.
  unconfigured?: boolean
  // A token kept after a bot challenge blocked the post-login check: connected, site not yet verified.
  unverified?: boolean
  // The global Moodle lock (a request, its 3 s cooldown, a login or an open challenge window); pushed only.
  moodleBusy?: boolean
  // Block mode's challenge window: up, and on screen waiting for a captcha; pushed only. `solved`
  // counts this auto process's captcha solves, rising by one in the frame that turns `captcha` false.
  challenge?: { open: boolean; captcha: boolean; solved?: number }
  // A zoom download waits for the user to solve a captcha in the on-screen Chrome window; pushed only,
  // and false on a frame from a server that predates the field.
  zoomCaptcha?: boolean
  // The stored token's site URL when it belongs to another site than the selected one, which a Connect
  // here would delete; pushed only, as the wire's `storedSite`.
  tokenSite?: string | null
}

// A `/auth/events` frame as sent; `storedSite` is renamed so it never reads as the configured site.
type AuthFrame = Omit<AuthStatus, 'tokenSite'> & { storedSite?: string | null }

// What a `site_blocked` says about the challenge window: on screen with a captcha to solve, opened
// hidden with its clearance still valid, still walled with nothing to solve (`walled`),
// unable to launch (`false`), or none for this path (`null`).
export type ChallengeWindow = 'captcha' | 'ready' | 'walled' | false | null

export function challengeWindowOf(params: ErrorParams | null | undefined): ChallengeWindow {
  const value = params?.challengeWindow
  return value === 'captcha' || value === 'ready' || value === 'walled' || value === false
    ? value
    : null
}

// Which file the item lands on disk as; the destination is derived server-side from `ref`.
// A Google Drive row is 'unknown': its file type is only knowable from a download-time probe.
export type Media = 'video' | 'audio' | 'material' | 'assignment' | 'unknown'

// What a probe found the file to be. A probed row resolves to video or audio; 'unsupported' is any other
// file auto can't use (a PDF or .zip included).
export type ProbedMedia = 'video' | 'audio'
// A download answer's settled identity: a probe verdict, or a Moodle resource row's 'material'.
export type ResolvedMedia = Exclude<Media, 'unknown'> | 'unsupported'

// A discovery item; `ref` is opaque — round-trip it, never parse it. `resolvedMedia` and
// `likelyRecording` are covered in docs/DOWNLOADS.md §Discovery.
export interface Item {
  ref: string
  title: string
  kind: Kind
  media: Media
  resolvedMedia?: ResolvedMedia
  expandable: boolean
  section: string
  likelyRecording?: boolean
  // Moodle's last-modified time in unix ms; omitted when Moodle has none (zoom links, playlist children).
  modifiedAt?: number
  // Auto's verdict that downloading this row reaches the Moodle host, so it waits out the Moodle lock.
  // Advisory: the gate still enforces, and a wrong `false` is only the quiet 429.
  moodle: boolean
  // An assignment file only (`origin: 'assign'`): the Moodle assignment title verbatim — the row's
  // suggested destination — and the file's original name.
  origin?: string
  assignment?: string
  filename?: string
  // A material row whose file type the app can't store: shown greyed, never downloaded or selected.
  unsupported?: { code: string; params: ErrorParams }
}

// HTTP 401 { status: 'reconnect' }: the stored Moodle session is gone. Distinct type so the UI
// steers to the Reconnect pill instead of a generic error toast.
export class ReconnectError extends Error {
  constructor() {
    super('Moodle session expired — reconnect the account.')
    this.name = 'ReconnectError'
  }
}

export function isReconnectError(err: unknown): err is ReconnectError {
  return err instanceof ReconnectError
}

// HTTP 422 { status: 'unsupported' } from /list/expand: non-YouTube redirect target. Permanent
// failure — no retry prompt — and it names which source, so it carries the protocol's code.
export class UnsupportedError extends Error implements ServiceFailure {
  constructor(
    message: string,
    public code: string | null = null,
    public params: ErrorParams | null = null,
  ) {
    super(message)
    this.name = 'UnsupportedError'
  }
}

export function isUnsupportedError(err: unknown): err is UnsupportedError {
  return err instanceof UnsupportedError
}

// 503 `blocked`: a transient bot-protection challenge, never a reconnect. The body's `message` is a
// log line, so the UI writes its own copy (`downloads/downloadErrors`).
// `challengeWindow` is only on a block from a call the challenge window can carry (`ChallengeWindow`).
export class BlockedError extends Error {
  constructor(public challengeWindow: ChallengeWindow = null) {
    super('The site is refusing automated requests — bot-protection challenge.')
    this.name = 'BlockedError'
  }
}

export function isBlockedError(err: unknown): err is BlockedError {
  return err instanceof BlockedError
}

// HTTP 409 { status: 'passcode' }: recording gated behind a passcode the server lacks.
// The body's `name` is carried as `lecture` because it collides with Error.name.
export class PasscodeError extends Error {
  constructor(
    public reason: 'missing' | 'incorrect',
    public info?: { course?: string; lecture?: string },
  ) {
    super(`Zoom passcode ${reason}.`)
    this.name = 'PasscodeError'
  }
}

export function isPasscodeError(err: unknown): err is PasscodeError {
  return err instanceof PasscodeError
}

// The client's raw `send`, because its JSON path discards the body these endpoints encode meaning
// in; a downed service still throws the shared, already-toasted ConnectionError. See docs/SERVICES.md.
export async function postReconnectAware<T>(
  client: Client,
  path: string,
  body: unknown,
): Promise<T> {
  return sendReconnectAware<T>(client, path, 'POST', body)
}

async function sendReconnectAware<T>(
  client: Client,
  path: string,
  method: string,
  body?: unknown,
): Promise<T> {
  const res = await client.send(path, method, body === undefined ? {} : { json: body })
  if (!res.ok) {
    // Read from a clone, so a body that is none of these still reaches `failureError` unread.
    const data = await res
      .clone()
      .json()
      .catch(() => null)
    if (res.status === 401 && data?.status === 'reconnect') throw new ReconnectError()
    if (res.status === 422 && data?.status === 'unsupported') {
      throw new UnsupportedError(
        data.message ?? 'Unsupported recording source.',
        typeof data.code === 'string' ? data.code : null,
        data.params ?? null,
      )
    }
    if (res.status === 503 && data?.status === 'blocked')
      throw new BlockedError(challengeWindowOf(data.params))
    if (res.status === 409 && data?.status === 'passcode') {
      throw new PasscodeError(data.reason, { course: data.course, lecture: data.name })
    }
    throw await failureError(res)
  }
  if (hasNoBody(res)) return undefined as T
  return res.json() as Promise<T>
}

export async function listRecordings(courseUrl: string): Promise<Item[]> {
  const { items } = await postReconnectAware<{ items: Item[] }>(autoDownloader, '/list', {
    courseUrl,
  })
  return items
}

// One course the connected account is enrolled in; `url` is `{site}/course/view.php?id=N`, and `past` is
// a hidden or ended course. `name` is in the requested language; `code` is Moodle's shortname, picker-only.
export interface EnrolledCourse {
  id: number
  name: string
  code: string | null
  url: string
  past: boolean
}

// `available: false` is an answer: the login found the site's course list closed to the Moodle app.
export type EnrolledCourses = { available: false } | { available: true; courses: EnrolledCourse[] }

// The account's courses, sorted by name, named in `lang` — one Moodle call, so it goes through the Moodle lock.
export async function fetchEnrolledCourses(lang: string): Promise<EnrolledCourses> {
  return sendReconnectAware<EnrolledCourses>(autoDownloader, path`/courses?lang=${lang}`, 'GET')
}

// Vets a pasted course URL before it is saved: strictly a course page the account can open. A refusal
// throws `course_url_not_course_page`, `course_url_unsupported_site` or `course_not_accessible`.
export async function checkCourseUrl(courseUrl: string): Promise<void> {
  await postReconnectAware<void>(autoDownloader, '/courses/check', { courseUrl })
}

// Resolve one expandable item into its downloadable children.
export async function expandItem(ref: string): Promise<Item[]> {
  const { items } = await postReconnectAware<{ items: Item[] }>(autoDownloader, '/list/expand', {
    ref,
  })
  return items
}

export async function saveZoomPasscode({
  course,
  name,
  passcode,
  scope,
}: {
  course: string
  name: string
  passcode: string
  scope: 'course' | 'lecture'
}): Promise<void> {
  await autoDownloader.post<void>('/zoom/passcode', {
    json: { course, name, passcode, scope },
  })
}

// yt-dlp as the auto-downloader's boot probe found it; answers once that probe settles.
export async function fetchAutoDownloaderTools(): Promise<ToolReport> {
  return (await autoDownloader.get<{ tools: ToolReport }>('/tools')).tools
}

// A 409 `moodle_site_not_configured` is an answer, not a failure: there is simply no site yet.
export async function fetchAuthStatus(): Promise<AuthStatus> {
  try {
    return await autoDownloader.get<AuthStatus>('/auth/status')
  } catch (err) {
    if (err instanceof RequestError && err.code === 'moodle_site_not_configured') {
      return { connected: false, expired: false, unconfigured: true }
    }
    throw err
  }
}

// The login state on subscribe and on every change, no replay; a downed service keeps the native retry.
// `onOpen` fires on every (re)connect, before that connection's first frame; `onLost` when the stream drops.
export function subscribeAuth(
  onState: (state: AuthStatus) => void,
  onOpen?: () => void,
  onLost?: () => void,
): () => void {
  const es = new EventSource(withSecretParam(autoDownloader.url('/auth/events')))
  if (onOpen) es.onopen = onOpen
  if (onLost) es.onerror = onLost
  es.onmessage = (e) => {
    try {
      const { storedSite, ...frame } = JSON.parse(e.data) as AuthFrame
      onState({ ...frame, zoomCaptcha: frame.zoomCaptcha === true, tokenSite: storedSite })
    } catch {
      // A frame that is not JSON carries no state.
    }
  }
  return () => es.close()
}

// Starts the login on the host (a headed browser for MFA) and returns at once; the outcome arrives on
// `subscribeAuth`.
export async function connectAuth(): Promise<{ status: string }> {
  return autoDownloader.post<{ status: string }>('/auth/connect')
}

// Re-verifies the stored unverified token. A site the check refuses throws an `UnsupportedError`
// carrying `moodle_site_unsupported`, a bot challenge a `BlockedError`, a vanished token a `ReconnectError`.
export async function completeAuth(): Promise<{ connected: boolean }> {
  return postReconnectAware<{ connected: boolean }>(autoDownloader, '/auth/complete', {})
}

// Brings every Chrome window waiting on a captcha to the front; a 409 `no_window_waiting` means none is.
export async function showWindow(): Promise<{ raised: string[] }> {
  return autoDownloader.post<{ raised: string[] }>('/window/show')
}

// Deletes the stored session locally; reconnecting costs a full headed MFA round-trip. Idempotent.
export async function disconnectAuth(): Promise<{ connected: boolean }> {
  return autoDownloader.post<{ connected: boolean }>('/auth/disconnect')
}
