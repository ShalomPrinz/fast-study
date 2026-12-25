// @vitest-environment jsdom
import { createElement, type ReactNode } from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import {
  PasscodeError,
  ReconnectError,
  UnsupportedError,
  type Item,
} from '@/services/autoDownloader'
import type { JobProgress } from '@/shared/contexts/DownloadJobsContext'
import type { DownloadJob } from '@/services/downloadServer'
import { isRowStarting, otherDownloadInto, publish } from '@/shared/contexts/DownloadJobsContext'
import { ResolvedMediaContext } from '@/features/downloads/session/ResolvedMediaContext'
import { RowEditsDispatchContext } from '@/features/downloads/session/RowEditsContext'
import {
  MoodleLockProvider,
  useMoodleLockState,
} from '@/features/downloads/moodle-lock/MoodleLockContext'
import { MoodleBusyError } from '@/services/http'
import { useRecordingDownload } from './useRecordingDownload'

const {
  downloadItem,
  saveZoomPasscode,
  toastDownloadError,
  toastLectureBusy,
  runner,
  updateSkipped,
  toastFailure,
  tree,
} = vi.hoisted(() => ({
  updateSkipped: vi.fn(),
  toastFailure: vi.fn(),
  tree: { courses: [] as unknown[] },
  downloadItem: vi.fn(),
  saveZoomPasscode: vi.fn(),
  toastDownloadError: vi.fn(),
  toastLectureBusy: vi.fn(),
  runner: { status: null as unknown },
}))
vi.mock('@/services/downloadServer', () => ({ downloadItem }))
vi.mock('@/services/database', () => ({ updateSkipped }))
vi.mock('@/shared/utils/failure', () => ({ toastFailure }))
vi.mock('@/shared/contexts/CourseTreeContext', () => ({
  useCourseTreeContext: () => ({ courses: tree.courses }),
}))
// Partial: the hook's `is*` guards are `instanceof` checks, so the real error classes must stay.
vi.mock('@/services/autoDownloader', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  saveZoomPasscode,
}))
vi.mock('@/features/downloads/downloadErrors', () => ({
  toastDownloadError,
  toastLectureBusy,
}))
vi.mock('@/shared/contexts/RunnerStatusContext', () => ({
  useRunnerStatus: () => ({ status: runner.status }),
}))
vi.mock('@/services/toaster', () => ({
  toast: vi.fn(),
}))

const resolveMedia = vi.fn()
const setName = vi.fn()
const setKind = vi.fn()
const lock = vi.fn()
const onReconnect = vi.fn()

const ITEM = { ref: 'row-ref', title: 'Row title', kind: 'lecture' } as Item
const ROW_ARGS = { ref: 'row-ref', course: 'Algebra', name: 'Lecture 3', kind: 'lecture' }
const JOB = {
  id: 'job-1',
  title: 'Clip 2',
  ref: 'clip-ref',
  course: 'Algebra',
  kind: 'recitation',
} as JobProgress

function wrapper({ children }: { children: ReactNode }) {
  return createElement(
    MoodleLockProvider,
    { frame: null, children: null },
    createElement(
      ResolvedMediaContext.Provider,
      { value: resolveMedia },
      createElement(
        RowEditsDispatchContext.Provider,
        { value: { setName, setKind, lock, read: () => ({ edits: {}, locks: {} }) } },
        children,
      ),
    ),
  )
}

function render(siblings: string[] = []) {
  return renderHook(
    () =>
      useRecordingDownload({
        item: ITEM,
        course: 'Algebra',
        name: 'Lecture 3',
        kind: 'lecture',
        siblings,
        onReconnect,
      }),
    { wrapper },
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  runner.status = null
  tree.courses = []
})

// Under a busy pushed lock: whether this row's download takes the lock is the row's `moodle` flag alone.
function renderUnderBusyLock(moodle: boolean) {
  const busyWrapper = ({ children }: { children: ReactNode }) =>
    createElement(
      MoodleLockProvider,
      { frame: { moodleBusy: true }, children: null },
      createElement(
        ResolvedMediaContext.Provider,
        { value: resolveMedia },
        createElement(
          RowEditsDispatchContext.Provider,
          { value: { setName, setKind, lock, read: () => ({ edits: {}, locks: {} }) } },
          children,
        ),
      ),
    )
  return renderHook(
    () => ({
      row: useRecordingDownload({
        item: { ...ITEM, moodle },
        course: 'Algebra',
        name: 'Lecture 3',
        kind: 'lecture',
        siblings: [],
        onReconnect,
      }),
      lock: useMoodleLockState(),
    }),
    { wrapper: busyWrapper },
  )
}

describe('a row under a busy Moodle lock', () => {
  it('sends a Moodle row through the lock, claiming it while in flight', async () => {
    let finish!: (v: unknown) => void
    downloadItem.mockReturnValueOnce(new Promise((res) => (finish = res)))
    const { result } = renderUnderBusyLock(true)

    let done!: Promise<void>
    act(() => {
      done = result.current.row.download()
    })
    expect(result.current.lock).toEqual({ busy: true, claimed: true })
    await act(async () => {
      finish({ media: 'material', jobIds: ['j'], renames: [] })
      await done
    })
    expect(result.current.lock.claimed).toBe(false)
  })

  it('sends a non-Moodle row straight out, never touching the lock', async () => {
    let finish!: (v: unknown) => void
    downloadItem.mockReturnValueOnce(new Promise((res) => (finish = res)))
    const { result } = renderUnderBusyLock(false)

    let done!: Promise<void>
    act(() => {
      done = result.current.row.download()
    })
    expect(downloadItem).toHaveBeenCalledOnce()
    expect(result.current.lock).toEqual({ busy: true, claimed: false })
    await act(async () => {
      finish({ media: 'video', jobIds: ['j'], renames: [] })
      await done
    })
  })
})

describe('useRecordingDownload', () => {
  it('leaves the row as it was, untoasted, when a busy Moodle lock refuses it', async () => {
    downloadItem.mockRejectedValueOnce(new MoodleBusyError('lock taken'))
    const { result } = render()

    await act(() => result.current.download())

    expect(toastDownloadError).not.toHaveBeenCalled()
    expect(result.current.failed).toBe(false)
    expect(result.current.pending).toBe(false)
    // Nothing was accepted, so the row keeps following the suggestion.
    expect(lock).not.toHaveBeenCalled()
  })

  it('refuses to start while the pipeline runs or queues the target lecture', async () => {
    runner.status = {
      inFlight: [],
      queue: [{ course: 'Algebra', lecture: 'Lecture 3', kind: 'lecture', depth: 'full' }],
      overviewRunning: [],
    }
    const { result } = render()

    await act(() => result.current.download())

    expect(downloadItem).not.toHaveBeenCalled()
    expect(toastLectureBusy).toHaveBeenCalledWith('Lecture 3')
    expect(result.current.failed).toBe(false)
    expect(result.current.pending).toBe(false)
  })

  it('refuses a row download while the pipeline runs a split sibling it could overwrite', async () => {
    runner.status = {
      inFlight: [{ course: 'Algebra', lecture: 'Lecture 3.1', kind: 'lecture', depth: 'full' }],
      queue: [],
      overviewRunning: [],
    }
    const { result } = render(['Lecture 3.1', 'Lecture 3.2'])

    await act(() => result.current.download())

    expect(downloadItem).not.toHaveBeenCalled()
    expect(toastLectureBusy).toHaveBeenCalledWith('Lecture 3.1')
  })

  it('lets a clip retry through while the pipeline runs only its sibling clip', async () => {
    runner.status = {
      inFlight: [{ course: 'Algebra', lecture: 'Clip 1', kind: 'recitation', depth: 'full' }],
      queue: [],
      overviewRunning: [],
    }
    downloadItem.mockResolvedValueOnce({ media: 'video', jobIds: ['j'], renames: [] })
    const { result } = render(['Clip 1'])

    await act(() => result.current.retryClip(JOB))

    expect(toastLectureBusy).not.toHaveBeenCalled()
    expect(downloadItem).toHaveBeenCalledOnce()
    // A clip retry carries its job's own title, so it pins nothing on the row.
    expect(lock).not.toHaveBeenCalled()
  })

  it('resolves the row and adopts the server rename on success', async () => {
    let finish!: (v: unknown) => void
    downloadItem.mockReturnValueOnce(new Promise((res) => (finish = res)))
    const { result } = render()

    let done!: Promise<void>
    act(() => {
      done = result.current.download()
    })
    expect(result.current.pending).toBe(true)

    await act(async () => {
      finish({ media: 'video', jobIds: ['j'], renames: [{ ref: 'row-ref', name: 'Lecture 3_' }] })
      await done
    })

    expect(downloadItem).toHaveBeenCalledWith(ROW_ARGS)
    expect(resolveMedia).toHaveBeenCalledWith('row-ref', 'video')
    expect(setName).toHaveBeenCalledWith('row-ref', 'Lecture 3_')
    expect(lock).toHaveBeenCalledWith('row-ref', {
      course: 'Algebra',
      name: 'Lecture 3',
      kind: 'lecture',
    })
    expect(result.current.pending).toBe(false)
    expect(result.current.failed).toBe(false)
  })

  it('steers a reconnect error to the reconnect pill without a toast', async () => {
    downloadItem.mockRejectedValueOnce(new ReconnectError())
    const { result } = render()

    await act(() => result.current.download())

    expect(onReconnect).toHaveBeenCalledTimes(1)
    expect(toastDownloadError).not.toHaveBeenCalled()
    expect(result.current.failed).toBe(false)
  })

  it('resolves an unsupported file and marks the row failed', async () => {
    downloadItem.mockRejectedValueOnce(
      new UnsupportedError('zip', 'material_extension_missing', { file: 'a', ext: 'zip' }),
    )
    const { result } = render()

    await act(() => result.current.download())

    expect(resolveMedia).toHaveBeenCalledWith('row-ref', 'unsupported', {
      code: 'material_extension_missing',
      params: { file: 'a', ext: 'zip' },
    })
    expect(result.current.failed).toBe(true)
    expect(toastDownloadError).toHaveBeenCalledTimes(1)
    // Nothing was accepted, so the row keeps following the suggestion.
    expect(lock).not.toHaveBeenCalled()
  })

  it('toasts a generic failure without resolving the row', async () => {
    downloadItem.mockRejectedValueOnce(new Error('HTTP 500'))
    const { result } = render()

    await act(() => result.current.download())

    expect(toastDownloadError).toHaveBeenCalledTimes(1)
    expect(result.current.failed).toBe(true)
    expect(resolveMedia).not.toHaveBeenCalled()
    // Nothing was accepted, so the row keeps following the suggestion.
    expect(lock).not.toHaveBeenCalled()
  })

  it('opens the passcode gate on a row download and replays the row after saving', async () => {
    downloadItem
      .mockRejectedValueOnce(new PasscodeError('incorrect'))
      .mockResolvedValueOnce({ media: 'video', jobIds: [] })
    saveZoomPasscode.mockResolvedValueOnce(undefined)
    const { result } = render()

    await act(() => result.current.download())
    expect(result.current.passcode?.reason).toBe('incorrect')
    expect(lock).not.toHaveBeenCalled()

    await act(async () => {
      await result.current.passcode!.onSubmit('1234', 'course')
    })

    expect(saveZoomPasscode).toHaveBeenCalledWith({
      course: 'Algebra',
      name: 'Lecture 3',
      passcode: '1234',
      scope: 'course',
    })
    expect(result.current.passcode).toBeNull()
    expect(downloadItem).toHaveBeenCalledTimes(2)
    expect(downloadItem).toHaveBeenLastCalledWith(ROW_ARGS)
    // The resumed download is the accepted one, so it is the one that locks.
    expect(lock).toHaveBeenCalledOnce()
  })

  it('replays the clip, not the row, when a clip retry hit the passcode gate', async () => {
    downloadItem
      .mockRejectedValueOnce(new PasscodeError('missing'))
      .mockResolvedValueOnce({ media: 'video', jobIds: [] })
    saveZoomPasscode.mockResolvedValueOnce(undefined)
    const { result } = render()

    await act(() => result.current.retryClip(JOB))
    await act(async () => {
      await result.current.passcode!.onSubmit('1234', 'lecture')
    })

    expect(saveZoomPasscode).toHaveBeenCalledWith({
      course: 'Algebra',
      name: 'Clip 2',
      passcode: '1234',
      scope: 'lecture',
    })
    expect(downloadItem).toHaveBeenCalledTimes(2)
    expect(downloadItem).toHaveBeenLastCalledWith({
      ref: 'clip-ref',
      course: 'Algebra',
      name: 'Clip 2',
      kind: 'recitation',
      only: true,
    })
  })

  it('fails the row and replays nothing when saving the passcode fails', async () => {
    downloadItem.mockRejectedValueOnce(new PasscodeError('missing'))
    saveZoomPasscode.mockRejectedValueOnce(new Error('HTTP 500'))
    const { result } = render()

    await act(() => result.current.download())
    await act(async () => {
      await result.current.passcode!.onSubmit('1234', 'course')
    })

    expect(toastDownloadError).toHaveBeenCalledTimes(1)
    expect(result.current.failed).toBe(true)
    expect(result.current.passcode).toBeNull()
    expect(downloadItem).toHaveBeenCalledTimes(1)
  })

  it('fails the row and replays nothing when the prompt is cancelled', async () => {
    downloadItem.mockRejectedValueOnce(new PasscodeError('missing'))
    const { result } = render()

    await act(() => result.current.download())
    act(() => result.current.passcode!.onCancel())

    expect(result.current.passcode).toBeNull()
    expect(result.current.failed).toBe(true)
    expect(downloadItem).toHaveBeenCalledTimes(1)
  })

  it('ignores an empty passcode', async () => {
    downloadItem.mockRejectedValueOnce(new PasscodeError('missing'))
    const { result } = render()

    await act(() => result.current.download())
    await act(async () => {
      await result.current.passcode!.onSubmit('', 'course')
    })

    expect(saveZoomPasscode).not.toHaveBeenCalled()
    expect(result.current.passcode).not.toBeNull()
    expect(downloadItem).toHaveBeenCalledTimes(1)
  })
})

describe('un-skipping an accepted download', () => {
  it('removes a skipped row ref once the request is accepted', async () => {
    tree.courses = [{ name: 'Algebra', skipped: ['row-ref', 'other'] }]
    updateSkipped.mockResolvedValue([])
    downloadItem.mockResolvedValue({ media: 'video', jobIds: [], renames: [] })
    const { result } = render()
    await act(() => result.current.download())
    expect(updateSkipped).toHaveBeenCalledExactlyOnceWith('Algebra', { remove: ['row-ref'] })
    expect(downloadItem).toHaveBeenCalledOnce()
  })

  it('makes no call for a row that is not skipped', async () => {
    tree.courses = [{ name: 'Algebra', skipped: ['other'] }]
    downloadItem.mockResolvedValue({ media: 'video', jobIds: [], renames: [] })
    const { result } = render()
    await act(() => result.current.download())
    expect(updateSkipped).not.toHaveBeenCalled()
  })

  it('toasts a failed write without failing the download', async () => {
    tree.courses = [{ name: 'Algebra', skipped: ['row-ref'] }]
    updateSkipped.mockRejectedValue(new Error('nope'))
    downloadItem.mockResolvedValue({ media: 'video', jobIds: [], renames: [] })
    const { result } = render()
    await act(() => result.current.download())
    expect(toastFailure).toHaveBeenCalledOnce()
    expect(downloadItem).toHaveBeenCalledOnce()
  })

  it('makes no call when the request is refused', async () => {
    tree.courses = [{ name: 'Algebra', skipped: ['row-ref'] }]
    downloadItem.mockRejectedValueOnce(new MoodleBusyError('lock taken'))
    const { result } = render()
    await act(() => result.current.download())
    expect(updateSkipped).not.toHaveBeenCalled()
  })
})

describe('a row whose download is sent but has no job yet', () => {
  it('is visible as starting while the POST is unanswered, and after it succeeds until the next publish', async () => {
    let finish!: (v: unknown) => void
    downloadItem.mockReturnValueOnce(new Promise((res) => (finish = res)))
    const { result } = renderUnderBusyLock(false)

    let done!: Promise<void>
    act(() => {
      done = result.current.row.download()
    })
    expect(isRowStarting('Algebra', 'row-ref')).toBe(true)
    await act(async () => {
      finish({ media: 'video', jobIds: ['j'], renames: [] })
      await done
    })
    expect(isRowStarting('Algebra', 'row-ref')).toBe(true)
    act(() => publish([], []))
    expect(isRowStarting('Algebra', 'row-ref')).toBe(false)
  })

  it('clears at once when a snapshot already carrying the job was published before the POST answered', async () => {
    let finish!: (v: unknown) => void
    downloadItem.mockReturnValueOnce(new Promise((res) => (finish = res)))
    const { result } = renderUnderBusyLock(false)

    let done!: Promise<void>
    act(() => {
      done = result.current.row.download()
    })
    act(() =>
      publish(
        [{ id: 'j', ref: 'row-ref', course: 'Algebra', status: 'done' } as unknown as DownloadJob],
        [],
      ),
    )
    await act(async () => {
      finish({ media: 'video', jobIds: ['j'], renames: [] })
      await done
    })
    expect(isRowStarting('Algebra', 'row-ref')).toBe(false)
    act(() => publish([], []))
  })

  it('clears at once when the POST started no job', async () => {
    downloadItem.mockResolvedValueOnce({ media: 'video', jobIds: [], renames: [] })
    const { result } = renderUnderBusyLock(false)
    await act(() => result.current.row.download())
    expect(isRowStarting('Algebra', 'row-ref')).toBe(false)
  })

  it('clears when the POST fails', async () => {
    let fail!: (e: unknown) => void
    downloadItem.mockReturnValueOnce(new Promise((_, rej) => (fail = rej)))
    const { result } = renderUnderBusyLock(false)

    let done!: Promise<void>
    act(() => {
      done = result.current.row.download()
    })
    expect(isRowStarting('Algebra', 'row-ref')).toBe(true)
    await act(async () => {
      fail(new Error('boom'))
      await done
    })
    expect(isRowStarting('Algebra', 'row-ref')).toBe(false)
  })
})

describe('otherDownloadInto', () => {
  const job = (over: Partial<DownloadJob>) =>
    ({
      id: 'j',
      ref: 'other',
      course: 'Algebra',
      lecture: '8.2',
      kind: 'lecture',
      media: null,
      operation: 'download:zoom',
      status: 'running',
      ...over,
    }) as DownloadJob
  const into = (name: string, splits = true) =>
    otherDownloadInto('Algebra', 'lecture', name, 'mine', splits)

  it('matches a live job on the name or one of its split parts', () => {
    publish([job({ status: 'queued' })], [])
    expect(into('8.2', false)).toBe(true)
    expect(into('8')).toBe(true)
    expect(into('8', false)).toBe(false)
    expect(into('9')).toBe(false)
  })

  it('counts a job no row owns', () => {
    publish([job({ ref: null })], [])
    expect(into('8.2')).toBe(true)
  })

  it.each<[string, Partial<DownloadJob>]>([
    ['its own row', { ref: 'mine' }],
    ['a finished job', { status: 'done' }],
    ['another course', { course: 'Calculus' }],
    ['another kind', { kind: 'recitation' }],
    ['an assignment', { media: 'assignment' }],
    ['a material', { operation: 'download:material' }],
  ])('ignores %s', (_label, over) => {
    publish([job(over)], [])
    expect(into('8.2')).toBe(false)
  })

  it('sees a row that is only starting, including the parts it may split into', async () => {
    publish([], [])
    let finish!: (v: unknown) => void
    downloadItem.mockReturnValueOnce(new Promise((res) => (finish = res)))
    const { result } = renderUnderBusyLock(false)
    let done!: Promise<void>
    act(() => {
      done = result.current.row.download()
    })
    expect(otherDownloadInto('Algebra', 'lecture', 'Lecture 3', 'mine', false)).toBe(true)
    expect(otherDownloadInto('Algebra', 'lecture', 'Lecture 3.2', 'mine', false)).toBe(true)
    expect(otherDownloadInto('Algebra', 'lecture', 'Lecture 3', 'row-ref', true)).toBe(false)
    await act(async () => {
      finish({ media: 'video', jobIds: [], renames: [] })
      await done
    })
    expect(into('Lecture 3')).toBe(false)
  })
})
