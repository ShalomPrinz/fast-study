// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createElement, type ReactNode } from 'react'
import { I18nProvider } from '@lingui/react'
import { setupI18n } from '@lingui/core'
import { renderHook, act } from '@testing-library/react'
import type { Item } from '@/services/autoDownloader'
import { useBulkRun } from './useBulkRun'

const {
  updateSkipped,
  toastFailure,
  startSectionRun,
  tree,
  hasResource,
  isRowStarting,
  anyDownloadInto,
  resolveMedia,
  runState,
} = vi.hoisted(() => ({
  resolveMedia: vi.fn(),
  runState: { current: null as unknown },
  isRowStarting: vi.fn(),
  anyDownloadInto: vi.fn(),
  updateSkipped: vi.fn(),
  toastFailure: vi.fn(),
  startSectionRun: vi.fn(),
  tree: { courses: [] as unknown[] },
  hasResource: vi.fn(),
}))
vi.mock('@/services/database', () => ({ updateSkipped }))
vi.mock('@/shared/utils/failure', () => ({ toastFailure }))
vi.mock('@/services/toaster', () => ({ toast: vi.fn() }))
vi.mock('@/services/downloadServer', () => ({
  startSectionRun,
  cancelRun: vi.fn(),
  resumeRun: vi.fn(),
}))
vi.mock('@/services/autoDownloader', () => ({ saveZoomPasscode: vi.fn() }))
vi.mock('@/shared/contexts/CourseTreeContext', () => ({
  useCourseTreeContext: () => ({ courses: tree.courses }),
}))
vi.mock('@/shared/contexts/RunnerStatusContext', () => ({
  useRunnerStatus: () => ({ status: null }),
}))
vi.mock('@/shared/contexts/DownloadJobsContext', () => ({
  useJobsByRef: () => ({}),
  getJobsByRef: () => new Map(),
  isRowStarting,
  jobsForRef: () => [],
  jobsForTarget: () => [],
}))
vi.mock('./SectionRunsContext', () => ({
  useSectionRun: () => runState.current,
  anyDownloadInto,
}))
vi.mock('@/features/downloads/moodle-lock/MoodleLockContext', () => ({
  useWithMoodleLock: () => (f: () => Promise<unknown>) => f(),
}))
vi.mock('@/features/downloads/session/ResolvedMediaContext', () => ({
  useResolveMedia: () => resolveMedia,
}))
vi.mock('@/features/downloads/session/RowEditsContext', () => ({
  useRowEditsDispatch: () => ({
    setName: vi.fn(),
    lock: vi.fn(),
    read: () => ({ edits: {}, locks: {} }),
  }),
  resolveRow: (item: Item) => ({ name: item.title, kind: 'lecture' }),
}))
vi.mock('@/features/downloads/existingItems', () => ({
  hasResource,
  overwritesSource: () => false,
  splitSiblings: () => [],
}))

const item = (ref: string) => ({ ref, title: ref, media: 'video' }) as unknown as Item

beforeEach(() => {
  vi.clearAllMocks()
  runState.current = null
  startSectionRun.mockResolvedValue([])
  isRowStarting.mockReturnValue(false)
  anyDownloadInto.mockReturnValue(false)
  hasResource.mockImplementation((i: Item) => i.ref === 'done')
  tree.courses = [{ name: 'Algebra', skipped: ['a', 'done', 'b'] }]
})

const i18n = setupI18n({ locale: 'en', messages: { en: {} } })
const wrapper = ({ children }: { children: ReactNode }) =>
  createElement(I18nProvider, { i18n, children })

function start(queue: Item[]) {
  const { result } = renderHook(() => useBulkRun('sec', 'Algebra', 'Section'), { wrapper })
  return act(() => result.current.start(queue, false))
}

describe('useBulkRun un-skipping', () => {
  it('sends one remove with only skipped, pending refs', async () => {
    await start([item('a'), item('x'), item('done'), item('b')])
    expect(updateSkipped).toHaveBeenCalledExactlyOnceWith('Algebra', { remove: ['a', 'b'] })
    expect(startSectionRun).toHaveBeenCalledOnce()
  })

  it('makes no call when no pending ref is skipped', async () => {
    await start([item('x'), item('done')])
    expect(updateSkipped).not.toHaveBeenCalled()
  })

  it('toasts a failed write and still starts the run', async () => {
    updateSkipped.mockRejectedValue(new Error('nope'))
    await start([item('a')])
    expect(toastFailure).toHaveBeenCalledOnce()
    expect(startSectionRun).toHaveBeenCalledOnce()
  })
})

describe('useBulkRun rows whose own download was just started', () => {
  it('skips a row whose start is sent but has no job yet, and sends the rest as pending', async () => {
    isRowStarting.mockImplementation((_course: string, ref: string) => ref === 'x')
    await start([item('x'), item('y')])
    const { targets } = startSectionRun.mock.calls[0][0]
    expect(
      targets.map((t: { ref: string; disposition: string }) => [t.ref, t.disposition]),
    ).toEqual([
      ['x', 'skipped'],
      ['y', 'pending'],
    ])
  })
})

describe('useBulkRun rows into a lecture another download is writing', () => {
  it('skips that row and sends the rest as pending', async () => {
    anyDownloadInto.mockImplementation((_c: string, _k: string, name: string) => name === 'x')
    await start([item('x'), item('y')])
    const { targets } = startSectionRun.mock.calls[0][0]
    expect(targets.map((t: { disposition: string }) => t.disposition)).toEqual([
      'skipped',
      'pending',
    ])
  })
})

describe('useBulkRun run verdicts', () => {
  it('reports an audio target resolved by the server like a video one', () => {
    runState.current = {
      status: 'running',
      targets: [{ ref: 'a', media: 'audio', disposition: 'queued' }],
    }
    renderHook(() => useBulkRun('sec', 'Algebra', 'Section'), { wrapper })
    expect(resolveMedia).toHaveBeenCalledExactlyOnceWith('a', 'audio', undefined)
  })

  it("stamps a refused target's code and params onto its row", () => {
    runState.current = {
      status: 'running',
      targets: [
        {
          ref: 'm',
          media: 'unsupported',
          disposition: 'unsupported',
          code: 'material_extension_missing',
          params: { file: 'a', ext: 'zip' },
        },
      ],
    }
    renderHook(() => useBulkRun('sec', 'Algebra', 'Section'), { wrapper })
    expect(resolveMedia).toHaveBeenCalledExactlyOnceWith('m', 'unsupported', {
      code: 'material_extension_missing',
      params: { file: 'a', ext: 'zip' },
    })
  })
})
