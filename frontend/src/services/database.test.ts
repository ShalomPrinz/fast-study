import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  importVideo,
  uploadVideo,
  uploadVideoWithProgress,
  deleteFile,
  deleteMaterial,
  renameCourse,
  renameLecture,
  renameAssignment,
} from './database'
import { ConnectionError, type RequestError } from './http'

// Minimal stand-ins for the parts of Response the http client touches.
function noContent(): Response {
  return {
    ok: true,
    status: 204,
    headers: { get: () => null },
  } as unknown as Response
}

function failed(status: number): Response {
  return {
    ok: false,
    status,
    statusText: 'Error',
    headers: { get: () => null },
    text: async () => '',
  } as unknown as Response
}

function locked(): Response {
  return {
    ok: false,
    status: 423,
    statusText: 'Locked',
    headers: { get: () => null },
    text: async () =>
      '{"error": "summary.pdf is open in another program. Close it and try again.", "code": "file_locked", "params": {"file": "summary.pdf"}}',
  } as unknown as Response
}

const VIDEO = new File([''], 'video.mp4')
const PUT_VIDEO = 'PUT http://localhost:8001/courses/C/lectures/L/video'
const POST_ARRIVED = 'POST http://localhost:8000/courses/C/lectures/L/video-arrived'

// Records every request and answers each by the caller's own `respond`.
function stubFetch(respond: (url: string) => Response) {
  const calls: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push(`${init.method} ${url}`)
      return respond(url)
    }),
  )
  return calls
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('uploadVideo', () => {
  it('reports the arrival to the backend once the PUT resolves', async () => {
    const calls = stubFetch(() => noContent())

    await uploadVideo('C', 'L', VIDEO)

    expect(calls).toEqual([PUT_VIDEO, POST_ARRIVED])
  })

  it('carries the kind through to both services', async () => {
    const calls = stubFetch(() => noContent())

    await uploadVideo('C', 'L', VIDEO, 'recitation')

    expect(calls).toEqual([`${PUT_VIDEO}?kind=recitation`, `${POST_ARRIVED}?kind=recitation`])
  })

  it('does not report when the PUT fails', async () => {
    const calls = stubFetch(() => failed(400))

    await expect(uploadVideo('C', 'L', VIDEO)).rejects.toThrow()

    expect(calls).toEqual([PUT_VIDEO])
  })

  it('resolves anyway when the report fails — the bytes are already stored', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const calls = stubFetch((url) => (url.includes('video-arrived') ? failed(500) : noContent()))

    await expect(uploadVideo('C', 'L', VIDEO)).resolves.toBeUndefined()

    expect(calls).toEqual([PUT_VIDEO, POST_ARRIVED])
    expect(error).toHaveBeenCalled()
  })
})

describe('uploadVideoWithProgress', () => {
  const CHECK_VIDEO = 'GET http://localhost:8001/courses/C/lectures/L/video/check'
  const opts = () => ({ signal: new AbortController().signal, onProgress: () => {} })

  // Counts XHRs opened; the preflight must refuse before the first.
  function stubXhr() {
    const opened: string[] = []
    class FakeXhr {
      upload = {}
      status = 204
      statusText = 'No Content'
      responseText = ''
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      onabort: (() => void) | null = null
      open(method: string, url: string) {
        opened.push(`${method} ${url}`)
      }
      setRequestHeader() {}
      send() {
        this.onload?.()
      }
      abort() {}
    }
    vi.stubGlobal('XMLHttpRequest', FakeXhr)
    return opened
  }

  it('refuses with the coded error and opens no upload when the preflight is refused', async () => {
    const calls = stubFetch(() => locked())
    const opened = stubXhr()

    const err = await uploadVideoWithProgress('C', 'L', VIDEO, 'lecture', opts()).catch((e) => e)

    expect((err as RequestError).code).toBe('file_locked')
    expect(calls).toEqual([CHECK_VIDEO])
    expect(opened).toEqual([])
  })

  it('sends the PUT once the preflight answers 204', async () => {
    const calls = stubFetch(() => noContent())
    const opened = stubXhr()

    await uploadVideoWithProgress('C', 'L', VIDEO, 'recitation', opts())

    expect(calls).toEqual([`${CHECK_VIDEO}?kind=recitation`])
    expect(opened).toEqual(['PUT http://localhost:8001/courses/C/lectures/L/video?kind=recitation'])
  })
})

describe('deleteFile', () => {
  it("carries the lock's code through, so the toast is written here and not by the service", async () => {
    stubFetch(() => locked())

    const err = (await deleteFile('C', 'L', 'summary.pdf').catch((e) => e)) as RequestError

    expect(err.code).toBe('file_locked')
  })
})

describe('deleteMaterial', () => {
  it('sends its own tree notify after the delete, since a raw delete broadcasts nothing', async () => {
    const calls = stubFetch(() => noContent())

    await deleteMaterial('C', 'L', 'material.pdf')

    expect(calls).toEqual([
      'DELETE http://localhost:8001/courses/C/lectures/L/files/material.pdf',
      'POST http://localhost:8001/notify',
    ])
  })

  it('does not report a failed delete as done, nor notify', async () => {
    const calls = stubFetch(() => failed(500))

    await expect(deleteMaterial('C', 'L', 'material.pdf')).rejects.toBeTruthy()
    expect(calls).toHaveLength(1)
  })
})

function answered(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => body,
  } as unknown as Response
}

// The page follows the folder the database created, never the typed name it may have sanitized.
describe('renameLecture and renameCourse', () => {
  it('answer the effective name the database reports', async () => {
    stubFetch(() => answered({ name: 'שיעור 1 מבוא' }))
    await expect(renameLecture('C', 'L', 'שיעור 1: מבוא?')).resolves.toBe('שיעור 1 מבוא')

    stubFetch(() => answered({ name: 'x two' }))
    await expect(renameCourse('C', 'x: two')).resolves.toBe('x two')
  })
})

describe('renameAssignment', () => {
  it('PATCHes the assignment and answers the effective name', async () => {
    const calls = stubFetch(() => answered({ name: 'HW 1' }))
    await expect(renameAssignment('C', 'HW: 1', 'HW 1')).resolves.toBe('HW 1')
    expect(calls[0]).toContain('PATCH ')
    expect(calls[0]).toContain('/courses/C/assignments/')
  })
})

describe('importVideo', () => {
  it('maps a body read that dies mid-stream to a ConnectionError', async () => {
    const body = new ReadableStream({
      pull() {
        throw new TypeError('network error')
      },
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, status: 200, body }) as unknown as Response),
    )
    await expect(
      importVideo('C', 'L', { path: '/v.mp4', mode: 'copy' }, 'lecture', {
        signal: new AbortController().signal,
        onProgress: () => {},
      }),
    ).rejects.toBeInstanceOf(ConnectionError)
  })
})
