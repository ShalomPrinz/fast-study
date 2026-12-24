// @vitest-environment jsdom
import { createElement, type ReactNode } from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, render as renderNode, act } from '@testing-library/react'
import { I18nProvider } from '@lingui/react'
import { i18n } from '@lingui/core'
import type { Course, RunnerStatus } from '@/types'
import { STUCK_MS } from '@/shared/utils/treeTurns'
import { SnapshotProvider } from './SnapshotProvider'
import { useCourseTreeContext } from './CourseTreeContext'
import { useRunnerStatus } from './RunnerStatusContext'

const { fetchRunnerStatus, fetchTree, notify } = vi.hoisted(() => ({
  fetchRunnerStatus: vi.fn(),
  fetchTree: vi.fn(),
  notify: { cb: (_m?: string[]) => {} },
}))
vi.mock('@/services/backend', () => ({ fetchRunnerStatus, fetchTree, runAll: vi.fn() }))
vi.mock('@/services/toaster', () => ({ toast: vi.fn() }))
vi.mock('@/services/events', () => ({
  subscribeNotify: (cb: (m: string[]) => void, topics?: string[]) => {
    notify.cb = (m = topics ?? []) => cb(m)
    return () => {}
  },
}))

// A status and a tree tagged with the same version, so a render can tell whether they agree.
const status = (v: number) =>
  ({
    runner: { running: true, lastError: null },
    inFlight: [],
    errors: {},
    notices: [],
    v,
  }) as unknown as RunnerStatus
const tree = (v: number) =>
  [{ name: `v${v}`, lectures: [], recitations: [] }] as unknown as Course[]

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

// Every render's (status version, tree version, loaded), in order.
function render() {
  const seen: string[] = []
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(SnapshotProvider, { children })
  const hook = renderHook(
    () => {
      const { status: s } = useRunnerStatus()
      const { courses, loaded } = useCourseTreeContext()
      const sv = s ? (s as unknown as { v: number }).v : '-'
      seen.push(`${sv}/${courses[0]?.name ?? '-'}/${loaded}`)
      return { status: s, courses, loaded }
    },
    { wrapper },
  )
  return { ...hook, seen }
}

beforeEach(() => {
  fetchRunnerStatus.mockReset()
  fetchTree.mockReset()
})

describe('a notify', () => {
  it('applies /status and /tree in one render, never a fresh status beside a stale tree', async () => {
    fetchRunnerStatus.mockResolvedValueOnce(status(1))
    fetchTree.mockResolvedValueOnce(tree(1))
    const { seen } = render()
    await act(async () => {})
    expect(seen.at(-1)).toBe('1/v1/true')

    const s2 = deferred<RunnerStatus>()
    const t2 = deferred<Course[]>()
    fetchRunnerStatus.mockReturnValueOnce(s2.promise)
    fetchTree.mockReturnValueOnce(t2.promise)
    act(() => {
      notify.cb()
    })
    await act(async () => s2.resolve(status(2)))
    expect(seen.at(-1)).toBe('1/v1/true')
    await act(async () => t2.resolve(tree(2)))

    expect(seen.at(-1)).toBe('2/v2/true')
    expect(seen).not.toContain('2/v1/true')
    expect(seen).not.toContain('1/v2/true')
  })

  it('waits for the pair in flight, then shows one newer pair for every notify meanwhile', async () => {
    const pairs = [1, 2].map(() => [deferred<RunnerStatus>(), deferred<Course[]>()] as const)
    for (const [s, c] of pairs) {
      fetchRunnerStatus.mockReturnValueOnce(s.promise)
      fetchTree.mockReturnValueOnce(c.promise)
    }
    const { seen } = render()
    act(() => {
      notify.cb()
      notify.cb(['tree'])
    })
    expect(fetchTree).toHaveBeenCalledTimes(1)
    expect(fetchRunnerStatus).toHaveBeenCalledTimes(1)

    await act(async () => {
      pairs[0][0].resolve(status(1))
      pairs[0][1].resolve(tree(1))
    })
    expect(seen.at(-1)).toBe('1/v1/true')
    await act(async () => {
      pairs[1][0].resolve(status(2))
      pairs[1][1].resolve(tree(2))
    })
    expect(seen.at(-1)).toBe('2/v2/true')
    expect(fetchTree).toHaveBeenCalledTimes(2)
    expect(fetchRunnerStatus).toHaveBeenCalledTimes(2)
  })

  it('moves on from a hung pair, and drops it when it lands after a newer one', async () => {
    vi.useFakeTimers()
    try {
      const s1 = deferred<RunnerStatus>()
      const t1 = deferred<Course[]>()
      fetchRunnerStatus.mockReturnValueOnce(s1.promise).mockResolvedValueOnce(status(2))
      fetchTree.mockReturnValueOnce(t1.promise).mockResolvedValueOnce(tree(2))
      const { seen } = render()
      act(() => {
        notify.cb()
      })
      await act(async () => vi.advanceTimersByTimeAsync(STUCK_MS))
      expect(seen.at(-1)).toBe('2/v2/true')

      await act(async () => {
        s1.resolve(status(1))
        t1.resolve(tree(1))
      })
      expect(seen.at(-1)).toBe('2/v2/true')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('a read with one side still out', () => {
  // Booted on 0/v0, with a pair out whose two sides are settled by hand.
  async function pairOut() {
    fetchRunnerStatus.mockResolvedValueOnce(status(0))
    fetchTree.mockResolvedValueOnce(tree(0))
    const hook = render()
    await act(async () => {})
    const s = deferred<RunnerStatus>()
    const t = deferred<Course[]>()
    fetchRunnerStatus.mockReturnValueOnce(s.promise)
    fetchTree.mockReturnValueOnce(t.promise)
    act(() => notify.cb())
    return { ...hook, s, t }
  }

  it('sends the next tree read once its /tree answers, and still lands when its /status does', async () => {
    const { seen, s, t } = await pairOut()
    await act(async () => t.resolve(tree(1)))
    fetchTree.mockReturnValueOnce(deferred<Course[]>().promise)
    await act(async () => notify.cb(['tree']))
    expect(fetchTree).toHaveBeenCalledTimes(3)

    await act(async () => s.resolve(status(1)))
    expect(seen.at(-1)).toBe('1/v1/true')
  })

  it('does not put its older tree over a newer one already applied', async () => {
    const { seen, s, t } = await pairOut()
    await act(async () => t.resolve(tree(1)))
    fetchTree.mockResolvedValueOnce(tree(2))
    await act(async () => notify.cb(['tree']))
    expect(seen.at(-1)).toBe('0/v2/true')

    await act(async () => s.resolve(status(1)))
    expect(seen.at(-1)).toBe('1/v2/true')
  })

  it('does not put its older status over a newer one already applied', async () => {
    const { seen, s, t } = await pairOut()
    await act(async () => s.resolve(status(1)))
    fetchRunnerStatus.mockResolvedValueOnce(status(2))
    await act(async () => notify.cb(['runner']))
    expect(seen.at(-1)).toBe('2/v0/true')

    await act(async () => t.resolve(tree(1)))
    expect(seen.at(-1)).toBe('2/v1/true')
  })

  it.each([
    ['has landed', true],
    ['is still out', false],
  ])('ignores its failed /tree when a newer tree read %s', async (_, landed) => {
    const s1 = deferred<RunnerStatus>()
    fetchRunnerStatus.mockReturnValueOnce(s1.promise)
    fetchTree.mockRejectedValueOnce(new Error('database restarting'))
    fetchTree.mockReturnValueOnce(landed ? Promise.resolve(tree(2)) : deferred().promise)
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(SnapshotProvider, { children })
    const { result } = renderHook(() => useCourseTreeContext(), { wrapper })
    await act(async () => {})
    await act(async () => notify.cb(['tree']))
    await act(async () => s1.resolve(status(1)))
    expect(result.current.loadFailed).toBe(false)
    expect(result.current.loaded).toBe(landed)
  })
})

describe('one side failing', () => {
  it('still applies the tree when /status fails', async () => {
    fetchRunnerStatus.mockRejectedValueOnce(new Error('backend down'))
    fetchTree.mockResolvedValueOnce(tree(1))
    const { seen } = render()
    await act(async () => {})
    expect(seen.at(-1)).toBe('-/v1/true')
  })

  it('still applies the status, and settles loaded, when /tree fails', async () => {
    fetchRunnerStatus.mockResolvedValueOnce(status(1))
    fetchTree.mockRejectedValueOnce(new Error('database down'))
    const { seen } = render()
    await act(async () => {})
    expect(seen.at(-1)).toBe('1/-/true')
  })

  it('leaves loaded unset when a waiting fetch owns the outcome, so no empty tree shows', async () => {
    const t2 = deferred<Course[]>()
    fetchRunnerStatus.mockResolvedValue(status(1))
    fetchTree
      .mockRejectedValueOnce(new Error('database restarting'))
      .mockReturnValueOnce(t2.promise)
    const { seen } = render()
    act(() => {
      notify.cb()
    })
    await act(async () => {})
    expect(seen.at(-1)).toBe('1/-/false')

    await act(async () => t2.resolve(tree(2)))
    expect(seen.at(-1)).toBe('1/v2/true')
  })
})

describe('refreshUntil', () => {
  // Booted on tree v1, with a notify's refetch out and refreshUntil's own waiting behind it.
  async function waitingFor(name: string) {
    fetchRunnerStatus.mockResolvedValue(status(1))
    fetchTree.mockResolvedValueOnce(tree(1))
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(SnapshotProvider, { children })
    const { result } = renderHook(() => useCourseTreeContext(), { wrapper })
    await act(async () => {})
    const fromNotify = deferred<Course[]>()
    const own = deferred<Course[]>()
    fetchTree.mockReturnValueOnce(fromNotify.promise).mockReturnValueOnce(own.promise)
    act(() => {
      notify.cb()
    })
    let settled = false
    act(() => {
      void result.current
        .refreshUntil((courses) => courses.some((c) => c.name === name))
        .then(() => (settled = true))
    })
    return { fromNotify, own, settled: () => settled }
  }

  it('settles at the first applied tree holding the name, though its own refetch has not landed', async () => {
    const { fromNotify, settled } = await waitingFor('v2')
    await act(async () => fromNotify.resolve(tree(2)))
    expect(settled()).toBe(true)
  })

  it('keeps waiting past a tree without the name, and settles when its own refetch does', async () => {
    const { fromNotify, own, settled } = await waitingFor('v9')
    await act(async () => fromNotify.resolve(tree(2)))
    expect(settled()).toBe(false)
    await act(async () => own.resolve(tree(3)))
    expect(settled()).toBe(true)
  })

  it('settles when its own refetch fails', async () => {
    const { fromNotify, own, settled } = await waitingFor('v9')
    await act(async () => fromNotify.resolve(tree(2)))
    await act(async () => own.reject(new Error('database down')))
    expect(settled()).toBe(true)
  })
})

describe('the course tree', () => {
  it('orders courses by name, whatever order the database lists them in', async () => {
    fetchRunnerStatus.mockResolvedValueOnce(status(1))
    const names = ['Physics', 'אלגברה', 'Calculus', 'biology', 'בדידה']
    fetchTree.mockResolvedValueOnce(
      names.map((name) => ({ name, lectures: [], recitations: [] })) as unknown as Course[],
    )
    const { result } = render()
    await act(async () => {})
    // Case-insensitive, Latin before Hebrew: a plain code-unit sort would put `biology` after `Physics`.
    expect(result.current.courses.map((c) => c.name)).toEqual([
      'biology',
      'Calculus',
      'Physics',
      'אלגברה',
      'בדידה',
    ])
  })
})

describe('live state while a tree read is out and another waits', () => {
  // Booted on 0/v0, with a tree-only read out and a tree-only follow-up behind it.
  async function busy() {
    fetchRunnerStatus.mockResolvedValueOnce(status(0))
    fetchTree.mockResolvedValueOnce(tree(0))
    const hook = render()
    await act(async () => {})
    const t1 = deferred<Course[]>()
    const t2 = deferred<Course[]>()
    fetchTree.mockReturnValueOnce(t1.promise).mockReturnValueOnce(t2.promise)
    act(() => {
      notify.cb(['tree'])
      notify.cb(['tree'])
    })
    return { ...hook, t1, t2 }
  }

  it('shows a runner-only notify at once, and the trees after it', async () => {
    const { seen, t1, t2 } = await busy()
    fetchRunnerStatus.mockResolvedValueOnce(status(1))
    await act(async () => notify.cb(['runner']))
    expect(seen.at(-1)).toBe('1/v0/true')

    await act(async () => t1.resolve(tree(1)))
    await act(async () => t2.resolve(tree(2)))
    expect(seen.at(-1)).toBe('1/v2/true')
    expect(fetchRunnerStatus).toHaveBeenCalledTimes(2)
  })

  it('shows a run this window started at once, without another tree read beside the one out', async () => {
    fetchRunnerStatus.mockResolvedValue(status(0))
    const t1 = deferred<Course[]>()
    fetchTree.mockResolvedValueOnce(tree(0)).mockReturnValueOnce(t1.promise)
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(SnapshotProvider, { children })
    const { result } = renderHook(() => useRunnerStatus(), { wrapper })
    await act(async () => {})
    act(() => notify.cb(['tree']))

    const entry = { course: 'C', lecture: 'L', kind: 'lecture', step: 'pdf', startedAt: '' }
    fetchRunnerStatus.mockResolvedValue({ ...status(1), inFlight: [entry] })
    await act(async () => result.current.markStarted('C', 'L', 'lecture'))
    expect(result.current.isInFlight('C', 'L', 'lecture')).toBe(true)
    expect(fetchTree).toHaveBeenCalledTimes(2)
  })
})

describe('markStarted', () => {
  const LOCKED = {
    step: 'pdf',
    message: 'summary.pdf is open in another program.',
    code: 'file_locked',
    params: { file: 'summary.pdf' },
    provider: null,
    blocked: false,
  }
  const failed = () =>
    ({
      ...status(1),
      errors: { 'C||L||lecture': LOCKED },
    }) as unknown as RunnerStatus

  // Booted after a failed attempt, with a pair issued before the next start still out.
  async function retried() {
    const sendUpdate = vi.fn()
    const stale = deferred<RunnerStatus>()
    const afterStart = deferred<RunnerStatus>()
    fetchRunnerStatus
      .mockResolvedValueOnce(failed())
      .mockReturnValueOnce(stale.promise)
      .mockReturnValueOnce(afterStart.promise)
    fetchTree.mockResolvedValue(tree(1))
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(SnapshotProvider, { sendUpdate, children })
    const { result } = renderHook(() => useRunnerStatus(), { wrapper })
    await act(async () => {})
    act(() => {
      notify.cb()
    })
    const errorToasts = () => sendUpdate.mock.calls.filter(([kind]) => kind === 'error').length
    return { result, errorToasts, stale, afterStart }
  }

  it("hides the previous attempt's error, even from a pair issued before the start", async () => {
    const { result, stale } = await retried()
    act(() => result.current.markStarted('C', 'L', 'lecture'))
    expect(result.current.getError('C', 'L', 'lecture')).toBeNull()

    await act(async () => stale.resolve(failed()))
    expect(result.current.getError('C', 'L', 'lecture')).toBeNull()
  })

  it('toasts an identical new failure once, though no refresh saw the error cleared', async () => {
    const { result, errorToasts, stale, afterStart } = await retried()
    act(() => result.current.markStarted('C', 'L', 'lecture'))
    await act(async () => stale.resolve(failed()))
    expect(errorToasts()).toBe(0)

    await act(async () => afterStart.resolve(failed()))
    expect(result.current.getError('C', 'L', 'lecture')).toEqual(LOCKED)
    expect(errorToasts()).toBe(1)
  })
})

describe('a merge error', () => {
  const FAILED = {
    step: 'merge',
    message: 'x',
    code: 'file_locked',
    params: { file: 'm.pdf' },
    provider: null,
    blocked: false,
  }
  const withError = (on: boolean) =>
    ({ ...status(1), errors: on ? { 'C||m||merged': FAILED } : {} }) as unknown as RunnerStatus

  it('toasts again when the same error disappears and reappears', async () => {
    const sendUpdate = vi.fn()
    fetchRunnerStatus
      .mockResolvedValueOnce(withError(false))
      .mockResolvedValueOnce(withError(true))
      .mockResolvedValueOnce(withError(false))
      .mockResolvedValueOnce(withError(true))
      .mockResolvedValueOnce(withError(true))
    fetchTree.mockResolvedValue(tree(1))
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(SnapshotProvider, { sendUpdate, children })
    renderHook(() => useRunnerStatus(), { wrapper })
    await act(async () => {})
    for (let i = 0; i < 4; i++)
      await act(async () => {
        notify.cb()
      })
    expect(sendUpdate.mock.calls.filter(([kind]) => kind === 'error')).toHaveLength(2)
  })
})

describe('a merged summary error', () => {
  it('toasts led by the merged summary, not a lecture', async () => {
    const sendUpdate = vi.fn()
    fetchTree.mockResolvedValue(tree(1))
    const quiet = {
      runner: { running: false, lastError: null },
      inFlight: [],
      notices: [],
      errors: {},
    }
    fetchRunnerStatus.mockResolvedValueOnce(quiet as unknown as RunnerStatus)
    fetchRunnerStatus.mockResolvedValueOnce({
      ...quiet,
      errors: {
        'C||m||merged_summary': {
          step: 'summarize',
          message: 'x',
          code: 'file_locked',
          params: { file: 'm.pdf' },
          provider: null,
          blocked: false,
        },
      },
    } as unknown as RunnerStatus)
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(SnapshotProvider, { sendUpdate, children })
    renderHook(() => useRunnerStatus(), { wrapper })
    await act(async () => {})
    act(() => {
      notify.cb()
    })
    await act(async () => {})
    const node = sendUpdate.mock.calls.find(([kind]) => kind === 'error')?.[1] as ReactNode
    const { container } = renderNode(createElement(I18nProvider, { i18n }, node))
    expect(container.querySelector('.service-error-lead')?.textContent).toBe('C · merged summary m')
  })
})

describe('an assignment run', () => {
  const error = {
    step: 'solution',
    message: 'x',
    code: 'assignment_generation_failed',
    params: { detail: 'boom' },
    provider: null,
    blocked: false,
  }
  const assignmentStatus = (withError: boolean) =>
    ({
      runner: { running: false, lastError: null },
      inFlight: [
        { course: 'C', lecture: 'A', kind: 'assignment', step: 'solution', startedAt: '' },
      ],
      notices: [],
      errors: withError ? { 'C||A||assignment': error } : {},
    }) as unknown as RunnerStatus

  it('is found by its own key, and its error toasts led by the assignment', async () => {
    const sendUpdate = vi.fn()
    fetchTree.mockResolvedValue(tree(1))
    fetchRunnerStatus.mockResolvedValueOnce(assignmentStatus(false))
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(SnapshotProvider, { sendUpdate, children })
    const { result } = renderHook(() => useRunnerStatus(), { wrapper })
    await act(async () => {})
    expect(result.current.getAssignmentRun('C', 'A')?.step).toBe('solution')
    expect(result.current.getInFlight('C', 'A', 'lecture')).toBeNull()

    fetchRunnerStatus.mockResolvedValueOnce(assignmentStatus(true))
    act(() => {
      notify.cb()
    })
    await act(async () => {})
    expect(result.current.getAssignmentError('C', 'A')).toEqual(error)

    const node = sendUpdate.mock.calls.find(([kind]) => kind === 'error')?.[1] as ReactNode
    const { container } = renderNode(createElement(I18nProvider, { i18n }, node))
    expect(container.querySelector('.service-error-lead')?.textContent).toBe('C · assignment A')
    expect(container.querySelector('.service-error-detail')?.textContent).toBe('boom')
  })

  it('toasts a file transcription failure led by its file and assignment', async () => {
    const sendUpdate = vi.fn()
    fetchTree.mockResolvedValue(tree(1))
    fetchRunnerStatus.mockResolvedValueOnce(assignmentStatus(false))
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(SnapshotProvider, { sendUpdate, children })
    renderHook(() => useRunnerStatus(), { wrapper })
    await act(async () => {})
    fetchRunnerStatus.mockResolvedValueOnce({
      ...assignmentStatus(false),
      errors: { 'C||A||assignment_file||hw.pdf': { ...error, step: 'transcribe' } },
    })
    act(() => {
      notify.cb()
    })
    await act(async () => {})
    const node = sendUpdate.mock.calls.find(([kind]) => kind === 'error')?.[1] as ReactNode
    const { container } = renderNode(createElement(I18nProvider, { i18n }, node))
    expect(container.querySelector('.service-error-lead')?.textContent).toBe(
      'C · assignment A · file hw.pdf',
    )
  })
})

describe('a topic-tagged notify', () => {
  async function booted() {
    fetchRunnerStatus.mockResolvedValue(status(1))
    fetchTree.mockResolvedValue(tree(1))
    const hook = render()
    await act(async () => {})
    fetchRunnerStatus.mockClear()
    fetchTree.mockClear()
    return hook
  }

  it('refetches only /status for runner', async () => {
    await booted()
    await act(async () => notify.cb(['runner']))
    expect(fetchRunnerStatus).toHaveBeenCalledTimes(1)
    expect(fetchTree).not.toHaveBeenCalled()
  })

  it('refetches only /tree for tree', async () => {
    await booted()
    await act(async () => notify.cb(['tree']))
    expect(fetchTree).toHaveBeenCalledTimes(1)
    expect(fetchRunnerStatus).not.toHaveBeenCalled()
  })

  it('refetches both for runner and tree', async () => {
    await booted()
    await act(async () => notify.cb(['runner', 'tree']))
    expect(fetchRunnerStatus).toHaveBeenCalledTimes(1)
    expect(fetchTree).toHaveBeenCalledTimes(1)
  })

  it("does not drop an older pair's /tree because a later /status-only fetch landed first", async () => {
    fetchRunnerStatus.mockResolvedValueOnce(status(1))
    fetchTree.mockResolvedValueOnce(tree(1))
    const { seen } = render()
    await act(async () => {})
    const s2 = deferred<RunnerStatus>()
    const t2 = deferred<Course[]>()
    fetchRunnerStatus.mockReturnValueOnce(s2.promise).mockResolvedValueOnce(status(3))
    fetchTree.mockReturnValueOnce(t2.promise)
    act(() => notify.cb(['runner', 'tree']))
    await act(async () => notify.cb(['runner']))
    await act(async () => {
      s2.resolve(status(2))
      t2.resolve(tree(2))
    })
    expect(seen.at(-1)).toBe('3/v2/true')
  })
})
