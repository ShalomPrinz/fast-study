import { describe, it, expect, vi, afterEach } from 'vitest'
import { isConnectionError, isMoodleBusyError, RequestError } from '@/services/http'
import {
  completeAuth,
  checkCourseUrl,
  connectAuth,
  expandItem,
  fetchAuthStatus,
  listRecordings,
  isBlockedError,
  isReconnectError,
  isUnsupportedError,
} from './autoDownloader'
import { loginFailure } from '@/features/downloads/downloadErrors'

const { reportConnectionError } = vi.hoisted(() => ({ reportConnectionError: vi.fn() }))
vi.mock('@/services/toaster', () => ({ toast: vi.fn() }))
vi.mock('@/services/serviceHealth', () => ({
  reportConnectionError,
  reportServiceAnswered: () => {},
}))

// A real Response, so the boundary can read a clone of the body and still hand the original on.
function withBody(status: number, body: unknown): Response {
  return Response.json(body, { status })
}

function stubFetch(res: Response) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => res),
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the blocked discriminator', () => {
  it('turns a 503 blocked body into a BlockedError', async () => {
    stubFetch(withBody(503, { status: 'blocked', message: 'a log line, not UI copy' }))

    const err = await listRecordings('https://lemida.example/course/1').catch((e) => e)

    expect(isBlockedError(err)).toBe(true)
  })

  it('never reads as a reconnect — the challenge says nothing about the session', async () => {
    stubFetch(withBody(503, { status: 'blocked', message: 'a log line, not UI copy' }))

    const err = await listRecordings('https://lemida.example/course/1').catch((e) => e)

    expect(isReconnectError(err)).toBe(false)
  })

  it('carries what the challenge window did, on a completion or a listing alike', async () => {
    for (const [sent, read] of [
      ['captcha', 'captcha'],
      ['ready', 'ready'],
      [false, false],
      [undefined, null],
      [true, null],
      ['other', null],
    ] as const) {
      const params = sent === undefined ? { detail: 'x' } : { challengeWindow: sent }
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => withBody(503, { status: 'blocked', code: 'site_blocked', params })),
      )
      const completed = await completeAuth().catch((e) => e)
      expect(isBlockedError(completed) && completed.challengeWindow).toBe(read)
      const listed = await listRecordings('https://lemida.example/course/1').catch((e) => e)
      expect(isBlockedError(listed) && listed.challengeWindow).toBe(read)
    }
  })

  it('leaves a 503 that is not the blocked body as a generic failure', async () => {
    stubFetch(withBody(503, { error: 'service unavailable' }))

    const err = await listRecordings('https://lemida.example/course/1').catch((e) => e)

    expect(isBlockedError(err)).toBe(false)
    expect(err).toBeInstanceOf(Error)
  })
})

describe('an unreachable auto-downloader', () => {
  it('throws the shared ConnectionError and toasts it once', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      }),
    )

    const err = await listRecordings('https://lemida.example/course/1').catch((e) => e)

    expect(isConnectionError(err)).toBe(true)
    expect(reportConnectionError).toHaveBeenCalledTimes(1)
  })
})

describe('any other refusal', () => {
  it("keeps the body's code and params", async () => {
    const body = { error: 'Moodle said no', code: 'moodle_ws_error', params: { detail: 'x' } }
    stubFetch(withBody(500, body))

    const err = await listRecordings('https://lemida.example/course/1').catch((e) => e)

    expect(err).toBeInstanceOf(RequestError)
    expect(err.code).toBe('moodle_ws_error')
    expect(err.params).toEqual({ detail: 'x' })
  })

  it('keeps the code on a discriminated status whose body is not the discriminator', async () => {
    stubFetch(withBody(401, { error: 'no', code: 'internal_error', params: {} }))

    const err = await listRecordings('https://lemida.example/course/1').catch((e) => e)

    expect(isReconnectError(err)).toBe(false)
    expect(err.code).toBe('internal_error')
  })
})

describe('the account with no university configured', () => {
  it('reads a 409 moodle_site_not_configured as an unconfigured answer, not a failure', async () => {
    stubFetch(
      withBody(409, {
        error: 'No Moodle site is configured.',
        code: 'moodle_site_not_configured',
        params: {},
      }),
    )
    expect(await fetchAuthStatus()).toEqual({
      connected: false,
      expired: false,
      unconfigured: true,
    })
  })

  it('still throws any other refusal', async () => {
    stubFetch(withBody(500, { error: 'boom', code: 'internal_error', params: {} }))
    expect(await fetchAuthStatus().catch((e) => e)).toBeInstanceOf(RequestError)
  })
})

describe('a login the site refuses', () => {
  it('carries moodle_site_unsupported and its reason out of a 422 /auth/complete', async () => {
    const params = {
      site: 'https://lemida.example',
      reason: 'missing_function',
      function: 'core_course_get_contents',
    }
    stubFetch(
      withBody(422, {
        status: 'unsupported',
        message: 'missing function',
        code: 'moodle_site_unsupported',
        params,
      }),
    )
    const err = await completeAuth().catch((e) => e)
    expect(isUnsupportedError(err)).toBe(true)
    expect(loginFailure(err)).toMatchObject({ code: 'moodle_site_unsupported', params })
  })

  it('throws a bot challenge during login as a block, and leaves it and the rest to the caller', async () => {
    stubFetch(
      withBody(503, {
        status: 'blocked',
        message: 'challenge',
        params: { challengeWindow: 'captcha' },
      }),
    )
    const err = await completeAuth().catch((e) => e)
    expect(err).toMatchObject({ name: 'BlockedError', challengeWindow: 'captcha' })
    expect(loginFailure(err)).toBeNull()
    expect(loginFailure(new RequestError('timed out', 'moodle_login_timeout'))).toBeNull()
  })
})

describe('subscribeAuth', () => {
  it('hands each unnamed frame on as the state, skips junk, and closes with the unsubscribe', async () => {
    const es: { onmessage?: (e: { data: string }) => void; close: () => void; url?: string } = {
      close: vi.fn(),
    }
    vi.stubGlobal(
      'EventSource',
      vi.fn(function (url: string) {
        es.url = url
        return es
      }),
    )
    const { subscribeAuth } = await import('./autoDownloader')
    const seen: unknown[] = []
    const stop = subscribeAuth((s) => seen.push(s))

    es.onmessage?.({ data: '{"phase":"pending","connected":false,"expired":false}' })
    es.onmessage?.({ data: 'not json' })
    es.onmessage?.({ data: '{"connected":false,"expired":false,"storedSite":"https://a.ac.il"}' })
    es.onmessage?.({ data: '{"connected":true,"expired":false,"zoomCaptcha":true}' })
    stop()

    expect(es.url).toContain('/auth/events')
    expect(seen).toEqual([
      // An absent `zoomCaptcha` (an older server) reads as false.
      { phase: 'pending', connected: false, expired: false, zoomCaptcha: false },
      { connected: false, expired: false, zoomCaptcha: false, tokenSite: 'https://a.ac.il' },
      { connected: true, expired: false, zoomCaptcha: true },
    ])
    expect(es.close).toHaveBeenCalled()
  })

  it('calls onLost when the stream errors', async () => {
    const es: { onerror?: () => void; close: () => void } = { close: vi.fn() }
    vi.stubGlobal(
      'EventSource',
      vi.fn(function () {
        return es
      }),
    )
    const { subscribeAuth } = await import('./autoDownloader')
    const lost = vi.fn()
    subscribeAuth(() => {}, undefined, lost)
    es.onerror?.()
    expect(lost).toHaveBeenCalledTimes(1)
  })
})

describe('the busy lock', () => {
  const BUSY = { status: 'busy', error: 'lock taken', code: 'moodle_busy', params: {} }

  it('turns a 429 moodle_busy into a MoodleBusyError on every Moodle route', async () => {
    for (const call of [
      () => listRecordings('https://lemida.example/course/1'),
      () => expandItem('ref-1'),
      () => completeAuth(),
      () => connectAuth(),
    ]) {
      stubFetch(withBody(429, BUSY))
      expect(isMoodleBusyError(await call().catch((e) => e))).toBe(true)
    }
  })

  it('leaves any other coded refusal a plain RequestError', async () => {
    stubFetch(withBody(409, { error: 'no site', code: 'moodle_site_not_configured' }))

    const err = await listRecordings('https://lemida.example/course/1').catch((e) => e)

    expect(isMoodleBusyError(err)).toBe(false)
  })
})

describe('checkCourseUrl', () => {
  it('resolves on a 204 with no body', async () => {
    stubFetch(new Response(null, { status: 204 }))
    await expect(
      checkCourseUrl('https://moodle.example/course/view.php?id=1'),
    ).resolves.toBeUndefined()
  })
})
