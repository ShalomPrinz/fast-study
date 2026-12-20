import { describe, it, expect, vi, beforeEach } from 'vitest'
import { RequestError } from '@/services/http'

const {
  importVideo,
  importMaterial,
  uploadMaterial,
  uploadVideoWithProgress,
  reportVideoArrived,
  bridge,
} = vi.hoisted(() => ({
  importVideo: vi.fn(),
  importMaterial: vi.fn(),
  uploadMaterial: vi.fn(),
  uploadVideoWithProgress: vi.fn(),
  reportVideoArrived: vi.fn(),
  bridge: { current: undefined as { pathForFile?: (f: File) => string } | undefined },
}))
vi.mock('@/services/database', () => ({
  importVideo,
  importMaterial,
  uploadMaterial,
  uploadVideoWithProgress,
}))
vi.mock('@/services/backend', () => ({ reportVideoArrived }))
vi.mock('@/services/runtime', async (orig) => ({
  ...(await orig<typeof import('@/services/runtime')>()),
  runtimeBridge: () => bridge.current,
}))

import {
  cancelImport,
  claimedByImports,
  importEntries,
  retryImport,
  startImport,
} from './ManualImportsContext'

const file = new File(['abcd'], 'lecture.mp4')
const request = {
  file,
  mode: 'copy' as const,
  course: 'Algo',
  lecture: 'L1',
  kind: 'lecture' as const,
}
const settle = () => new Promise((r) => setTimeout(r, 0))
const entry = (key: number) => importEntries().find((e) => e.key === key)!

beforeEach(() => {
  vi.resetAllMocks()
  bridge.current = undefined
  reportVideoArrived.mockResolvedValue(undefined)
})

describe('the import store', () => {
  it('uploads the bytes in a plain browser, follows progress, and reports the arrival on success', async () => {
    let progress: (c: number, t: number) => void = () => {}
    uploadVideoWithProgress.mockImplementation(async (_c, _l, _f, _k, o) => {
      progress = o.onProgress
      await settle()
    })
    const key = startImport(request)
    expect(entry(key).status).toBe('running')
    await Promise.resolve()
    progress(2, 4)
    expect(entry(key)).toMatchObject({ copied: 2, total: 4 })
    await settle()
    await settle()
    expect(entry(key).status).toBe('done')
    expect(reportVideoArrived).toHaveBeenCalledWith('Algo', 'L1', 'lecture')
    expect(importVideo).not.toHaveBeenCalled()
  })

  it('imports by path on the desktop, keeping the original-kept flag', async () => {
    bridge.current = { pathForFile: () => '/tmp/lecture.mp4' }
    importVideo.mockResolvedValue({ originalKept: true })
    const key = startImport({ ...request, mode: 'move' })
    await settle()
    expect(importVideo).toHaveBeenCalledWith(
      'Algo',
      'L1',
      { path: '/tmp/lecture.mp4', mode: 'move' },
      'lecture',
      expect.anything(),
      'video',
    )
    expect(entry(key)).toMatchObject({ status: 'done', originalKept: true })
  })

  it('sends an audio to the audio route, reports the arrival, and never to the materials route', async () => {
    bridge.current = { pathForFile: () => '/tmp/lecture.m4a' }
    importVideo.mockResolvedValue({ originalKept: false })
    const audio = { name: 'lecture.m4a', type: 'audio/mp4', size: 4 } as File
    const key = startImport({ ...request, file: audio, mode: 'move' })
    await settle()
    expect(importVideo).toHaveBeenCalledWith(
      'Algo',
      'L1',
      { path: '/tmp/lecture.m4a', mode: 'move' },
      'lecture',
      expect.anything(),
      'audio',
    )
    expect(importMaterial).not.toHaveBeenCalled()
    expect(reportVideoArrived).toHaveBeenCalledWith('Algo', 'L1', 'lecture')
    expect(entry(key).status).toBe('done')
  })

  it('uploads an audio in a plain browser through the source upload, not as a material', async () => {
    uploadVideoWithProgress.mockResolvedValue(undefined)
    const audio = { name: 'lecture.mp3', type: 'audio/mpeg', size: 4 } as File
    startImport({ ...request, file: audio })
    await settle()
    expect(uploadVideoWithProgress).toHaveBeenCalled()
    expect(uploadMaterial).not.toHaveBeenCalled()
  })

  it('keeps the original-kept flag of a material moved by path', async () => {
    bridge.current = { pathForFile: () => '/tmp/notes.pdf' }
    importMaterial.mockResolvedValue({ name: 'material.pdf', originalKept: true })
    const key = startImport({ ...request, file: new File(['x'], 'notes.pdf'), mode: 'move' })
    await settle()
    expect(entry(key)).toMatchObject({ status: 'done', originalKept: true })
  })

  it('imports a material by path or by upload, and never reports a video arrival', async () => {
    const pdf = new File(['x'], 'notes.pdf')
    bridge.current = { pathForFile: () => '/tmp/notes.pdf' }
    importMaterial.mockResolvedValue({ name: 'material.pdf', originalKept: false })
    const byPath = startImport({ ...request, file: pdf, mode: 'move' })
    await settle()
    expect(importMaterial).toHaveBeenCalledWith(
      'Algo',
      'L1',
      { path: '/tmp/notes.pdf', mode: 'move' },
      'lecture',
    )
    expect(entry(byPath).status).toBe('done')
    bridge.current = undefined
    uploadMaterial.mockResolvedValue(undefined)
    const byUpload = startImport({ ...request, file: pdf })
    await settle()
    expect(uploadMaterial).toHaveBeenCalledWith('Algo', 'L1', pdf, 'lecture')
    expect(entry(byUpload).status).toBe('done')
    expect(reportVideoArrived).not.toHaveBeenCalled()
    expect(importVideo).not.toHaveBeenCalled()
  })

  it('still ends done when reporting the arrival fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    uploadVideoWithProgress.mockResolvedValue(undefined)
    reportVideoArrived.mockRejectedValue(new Error('down'))
    const key = startImport(request)
    await settle()
    expect(entry(key).status).toBe('done')
  })

  it('keeps the coded failure, and a retry runs it again from the same file', async () => {
    uploadVideoWithProgress.mockRejectedValueOnce(
      new RequestError('nope', 'import_source_missing', { file: 'lecture.mp4' }),
    )
    const key = startImport(request)
    await settle()
    expect(entry(key)).toMatchObject({
      status: 'error',
      failure: { code: 'import_source_missing' },
    })
    expect(reportVideoArrived).not.toHaveBeenCalled()
    uploadVideoWithProgress.mockResolvedValueOnce(undefined)
    retryImport(key)
    await settle()
    expect(entry(key)).toMatchObject({ status: 'done', failure: null })
    expect(entry(key).file).toBe(file)
  })

  it('cancels a running import without reporting an arrival', async () => {
    uploadVideoWithProgress.mockImplementation(
      (_c, _l, _f, _k, o) =>
        new Promise((_, reject) =>
          o.signal.addEventListener('abort', () => reject(new DOMException('x', 'AbortError'))),
        ),
    )
    const key = startImport(request)
    await settle()
    cancelImport(key)
    await settle()
    expect(entry(key).status).toBe('cancelled')
    expect(reportVideoArrived).not.toHaveBeenCalled()
  })

  it('a Cancel after the copy finished does not abort and the entry ends on its real outcome', async () => {
    let progress: (c: number, t: number) => void = () => {}
    let finish: () => void = () => {}
    let signal: AbortSignal | undefined
    uploadVideoWithProgress.mockImplementation(
      (_c, _l, _f, _k, o) =>
        new Promise<void>((resolve) => {
          progress = o.onProgress
          signal = o.signal
          finish = resolve
        }),
    )
    const key = startImport(request)
    await settle()
    progress(4, 4)
    cancelImport(key)
    expect(signal?.aborted).toBe(false)
    expect(entry(key)).toMatchObject({ status: 'running', lateCancel: true })
    finish()
    await settle()
    expect(entry(key).status).toBe('done')
    expect(reportVideoArrived).toHaveBeenCalled()
  })

  it('claims the names of running and done imports only', async () => {
    uploadVideoWithProgress.mockRejectedValue(new Error('x'))
    const failed = startImport({ ...request, lecture: 'Failed' })
    await settle()
    uploadVideoWithProgress.mockResolvedValue(undefined)
    startImport({ ...request, lecture: 'Done' })
    await settle()
    const names = claimedByImports(importEntries()).map((c) => c.lecture)
    expect(names).toContain('Done')
    expect(names).not.toContain('Failed')
    expect(entry(failed).status).toBe('error')
  })
})
