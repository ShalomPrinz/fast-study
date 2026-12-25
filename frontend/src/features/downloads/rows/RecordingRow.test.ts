// @vitest-environment jsdom
import { createElement, type ReactNode } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, fireEvent, cleanup, screen } from '@testing-library/react'
import { i18n } from '@lingui/core'
import { I18nProvider } from '@lingui/react'
import type { Item } from '@/services/autoDownloader'
import type { PasscodePromptProps } from '@/features/downloads/bulk/PasscodePrompt'
import { MoodleLockProvider } from '@/features/downloads/moodle-lock/MoodleLockContext'
import { publish } from '@/shared/contexts/DownloadJobsContext'
import type { DownloadJob } from '@/services/downloadServer'
import RecordingRow from './RecordingRow'

const { hook } = vi.hoisted(() => ({
  hook: {
    download: vi.fn(),
    retryClip: vi.fn(),
    passcode: null as PasscodePromptProps | null,
    pending: false,
    retryingId: null as string | null,
    jobs: [] as object[],
  },
}))
vi.mock('./useRecordingDownload', () => ({
  useRecordingDownload: () => ({
    download: hook.download,
    retryClip: hook.retryClip,
    pending: hook.pending,
    retryingId: hook.retryingId,
    failed: false,
    passcode: hook.passcode,
  }),
}))
const runTarget = vi.hoisted(() => ({ current: null as unknown }))
vi.mock('@/features/downloads/bulk/SectionRunsContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useUnsupportedTarget: () => runTarget.current,
}))
vi.mock('@/shared/contexts/CourseTreeContext', () => ({
  useCourseTreeContext: () => ({ courses: [] }),
}))
vi.mock('@/shared/contexts/RunnerStatusContext', () => ({
  useRunnerStatus: () => ({ status: null }),
}))
vi.mock('@/features/lectures/rename/renameLock', () => ({ isLectureRenameLocked: () => false }))
vi.mock('@/shared/contexts/DownloadJobsContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useRowJobs: () => hook.jobs,
}))
vi.mock('@/features/downloads/session/RowEditsContext', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useRowEdit: () => ({
    kind: 'lecture',
    suggestion: 'Lecture 3',
    value: '',
    name: 'Lecture 3',
    setName: vi.fn(),
    setKind: vi.fn(),
  }),
}))
// The settled chip links into the course; the router itself is not under test.
vi.mock('react-router-dom', () => ({
  Link: ({ to, className, children }: { to: string; className: string; children: ReactNode }) =>
    createElement('a', { href: to, className }, children),
}))
// A downloaded video row: its re-download button opens the overwrite confirm.
const heldAt = { value: false }
vi.mock('@/features/downloads/existingItems', () => ({
  existingNames: () => [],
  materialsOf: () => [],
  materialHeldAt: () => heldAt.value,
  materialHolders: () => [],
  hasResource: (item: { media: string }) => item.media === 'video',
  holdsOtherSource: () => false,
  overwritesSource: () => true,
  splitSiblings: () => [],
  sourceHolder: () => undefined,
}))

i18n.activate('en')

const ITEM = { ref: 'r', title: 'Rec', kind: 'lecture', media: 'video', expandable: false } as Item

function tree(busy: boolean, moodle: boolean) {
  return createElement(I18nProvider, {
    i18n,
    children: createElement(MoodleLockProvider, {
      frame: { moodleBusy: busy },
      children: createElement(RecordingRow, {
        item: { ...ITEM, moodle },
        edit: undefined,
        lock: undefined,
        course: 'Algebra',
        onReconnect: vi.fn(),
      }),
    }),
  })
}

// The modal's primary action and its dismiss button, and the settled row's re-download icon.
const button = (sel: string) => document.querySelector(sel) as HTMLButtonElement
const SUBMIT = '.modal .btn--primary'
const CANCEL = '.modal .btn--ghost'
const AGAIN = '.pipeline-icon-btn'
const typePasscode = () =>
  fireEvent.change(document.querySelector('.passcode-input')!, { target: { value: '1234' } })

afterEach(cleanup)
beforeEach(() => {
  hook.download.mockReset()
  hook.retryClip.mockReset()
  publish([], [])
  hook.passcode = null
  hook.pending = false
  hook.retryingId = null
  hook.jobs = []
})

describe('RecordingRow modals under the Moodle lock', () => {
  it("disables the confirm's Yes while busy and re-enables it once the push clears", () => {
    const view = render(tree(false, true))
    fireEvent.click(button(AGAIN))
    view.rerender(tree(true, true))
    expect(button(SUBMIT).disabled).toBe(true)
    expect(button(CANCEL).disabled).toBe(false)
    fireEvent.click(button(SUBMIT))
    expect(hook.download).not.toHaveBeenCalled()
    view.rerender(tree(false, true))
    expect(button(SUBMIT).disabled).toBe(false)
    fireEvent.click(button(SUBMIT))
    expect(hook.download).toHaveBeenCalledTimes(1)
  })

  it("disables the passcode's Submit while busy and re-enables it once the push clears", () => {
    const onSubmit = vi.fn()
    hook.passcode = { reason: 'missing', busy: false, onSubmit, onCancel: vi.fn() }
    const view = render(tree(true, true))
    typePasscode()
    expect(button(SUBMIT).disabled).toBe(true)
    expect(button(CANCEL).disabled).toBe(false)
    fireEvent.submit(button(SUBMIT).closest('form')!)
    expect(onSubmit).not.toHaveBeenCalled()
    view.rerender(tree(false, true))
    expect(button(SUBMIT).disabled).toBe(false)
    fireEvent.click(button(SUBMIT))
    expect(onSubmit).toHaveBeenCalledWith('1234', 'course')
  })

  it('leaves both enabled on a row that does not reach Moodle', () => {
    hook.passcode = { reason: 'missing', busy: false, onSubmit: vi.fn(), onCancel: vi.fn() }
    render(tree(true, false))
    typePasscode()
    expect(button(SUBMIT).disabled).toBe(false)
    cleanup()
    // The confirm on its own, so the query cannot land on the passcode's Submit.
    hook.passcode = null
    render(tree(true, false))
    fireEvent.click(button(AGAIN))
    expect(document.querySelectorAll('.modal')).toHaveLength(1)
    expect(button(SUBMIT).disabled).toBe(false)
  })
})

describe('RecordingRow unknown rows', () => {
  it('shows Unsupported with Download disabled for a row probed as a non-video file', () => {
    const item = { ...ITEM, media: 'unknown', resolvedMedia: 'unsupported' } as Item
    render(
      createElement(I18nProvider, {
        i18n,
        children: createElement(MoodleLockProvider, {
          frame: { moodleBusy: false },
          children: createElement(RecordingRow, {
            item,
            edit: undefined,
            lock: undefined,
            course: 'Algebra',
            onReconnect: vi.fn(),
          }),
        }),
      }),
    )
    expect(document.querySelector('.chip--neutral')?.textContent).toBe('Unsupported')
    expect(document.body.textContent).not.toContain('Material')
    expect(button('.recording-download-btn').disabled).toBe(true)
  })
})

describe('RecordingRow unsupported material', () => {
  const mount = (item: Item) =>
    render(
      createElement(I18nProvider, {
        i18n,
        children: createElement(MoodleLockProvider, {
          frame: { moodleBusy: false },
          children: createElement(RecordingRow, {
            item,
            edit: undefined,
            lock: undefined,
            course: 'Algebra',
            onReconnect: vi.fn(),
          }),
        }),
      }),
    )
  afterEach(() => {
    runTarget.current = null
  })

  it('greys a material row a 422 resolved unsupported, with the reason', () => {
    mount({
      ...ITEM,
      media: 'material',
      resolvedMedia: 'unsupported',
      unsupported: { code: 'material_extension_missing', params: { file: 'a', ext: 'zip' } },
    } as Item)
    expect(button('.recording-download-btn').disabled).toBe(true)
    expect(document.querySelector('.recording-done-note')?.textContent).toBeTruthy()
  })

  it("shows a run target's recorded reason on its row", () => {
    runTarget.current = {
      disposition: 'unsupported',
      code: 'material_extension_missing',
      params: { file: 'a', ext: 'zip' },
    }
    mount({ ...ITEM, media: 'material' } as Item)
    expect(button('.recording-download-btn').disabled).toBe(true)
    expect(document.querySelector('.recording-done-note')?.textContent).toBeTruthy()
  })
})

describe('RecordingRow video rows', () => {
  it('is not greyed or noted by an unsupported verdict or run target', () => {
    runTarget.current = {
      disposition: 'unsupported',
      code: 'material_extension_missing',
      params: {},
    }
    render(
      createElement(I18nProvider, {
        i18n,
        children: createElement(MoodleLockProvider, {
          frame: { moodleBusy: false },
          children: createElement(RecordingRow, {
            item: { ...ITEM, media: 'video', resolvedMedia: 'unsupported' } as Item,
            edit: undefined,
            lock: undefined,
            course: 'Algebra',
            onReconnect: vi.fn(),
          }),
        }),
      }),
    )
    runTarget.current = null
    expect(document.querySelector('.recording-card--unsupported')).toBeNull()
    expect(document.querySelector('.recording-done-note')).toBeNull()
    expect(button('.pipeline-icon-btn').disabled).toBe(false)
  })
})

describe('RecordingRow probe-resolved material', () => {
  const item = { ...ITEM, media: 'unknown', resolvedMedia: 'material' } as Item
  const mount = () =>
    render(
      createElement(I18nProvider, {
        i18n,
        children: createElement(MoodleLockProvider, {
          frame: { moodleBusy: false },
          children: createElement(RecordingRow, {
            item,
            edit: undefined,
            lock: undefined,
            course: 'Algebra',
            onReconnect: vi.fn(),
          }),
        }),
      }),
    )

  it('is green per target like a declared material', () => {
    heldAt.value = true
    mount()
    expect(document.querySelector('.chip--ok')?.textContent).toContain('In Lecture 3')
  })

  it('is not green when the typed target lacks the material', () => {
    heldAt.value = false
    mount()
    expect(document.querySelector('.chip--ok')).toBeNull()
  })
})

describe('RecordingRow edit lock', () => {
  const job = (status: string) => ({
    id: 'j',
    title: 'Lecture 3',
    course: 'Algebra',
    kind: 'lecture',
    status,
    ref: 'r',
  })
  // The folded chip is the only way into the kind toggle and the name, so it carries the lock.
  const locked = () => [
    document.querySelector<HTMLButtonElement>('.recording-target, .recording-target-edit')!
      .disabled,
  ]

  it('locks kind and name while the download is pending or running', () => {
    hook.pending = true
    const view = render(tree(false, false))
    expect(locked()).toEqual([true])
    hook.pending = false
    hook.jobs = [job('running')]
    view.rerender(tree(false, false))
    expect(locked()).toEqual([true])
  })

  it('locks kind and name while a clip retry is pending', () => {
    hook.jobs = [job('error')]
    hook.retryingId = 'j'
    render(tree(false, false))
    expect(locked()).toEqual([true])
  })

  it('hints why on hover while locked', async () => {
    hook.pending = true
    const view = render(tree(false, false))
    fireEvent.mouseEnter(document.querySelector('.recording-target, .recording-target-edit')!)
    expect((await screen.findByRole('tooltip')).textContent).toBe("Can't change while downloading")
    hook.pending = false
    view.rerender(tree(false, false))
    // Unlocked, the chip hints what it does instead.
    expect(screen.queryByText("Can't change while downloading")).toBeNull()
  })

  it('folds an open editor away when the download starts', () => {
    const view = render(tree(false, false))
    fireEvent.click(document.querySelector('.recording-target, .recording-target-edit')!)
    expect(document.querySelector('.recording-name-input')).not.toBeNull()
    hook.pending = true
    view.rerender(tree(false, false))
    expect(document.querySelector('.recording-name-input')).toBeNull()
  })

  it('keeps the editor folded after the lock lifts', () => {
    const view = render(tree(false, false))
    fireEvent.click(document.querySelector('.recording-target, .recording-target-edit')!)
    hook.pending = true
    view.rerender(tree(false, false))
    hook.pending = false
    view.rerender(tree(false, false))
    expect(document.querySelector('.recording-name-input')).toBeNull()
  })

  it.each(['done', 'error', 'cancelled'])('unlocks once the job is %s', (status) => {
    hook.jobs = [job(status)]
    render(tree(false, false))
    expect(locked()).toEqual([false])
  })
})

const otherJob = (lecture: string) =>
  ({
    id: 'other',
    ref: null,
    course: 'Algebra',
    lecture,
    kind: 'lecture',
    media: null,
    operation: 'download:zoom',
    status: 'queued',
  }) as unknown as DownloadJob

const clip = (id: string, title: string, status: string) => ({
  id,
  title,
  ref: 'r',
  course: 'Algebra',
  kind: 'lecture',
  status,
  source: 'link',
})

describe('RecordingRow while another download writes into its lecture', () => {
  const message = () => document.querySelector('.modal')?.textContent

  it('asks once, in place of the overwrite confirm, and downloads only on Yes', () => {
    publish([otherJob('Lecture 3')], [])
    render(tree(false, false))
    fireEvent.click(button(AGAIN))
    expect(message()).toContain('Another download into Lecture 3')
    fireEvent.click(button(CANCEL))
    expect(message()).toBeUndefined()
    expect(hook.download).not.toHaveBeenCalled()
    fireEvent.click(button(AGAIN))
    fireEvent.click(button(SUBMIT))
    expect(hook.download).toHaveBeenCalledTimes(1)
    expect(message()).toBeUndefined()
  })

  it('asks before retrying a clip whose name another row is downloading', () => {
    hook.jobs = [clip('a', 'Lecture 3.1', 'error'), clip('b', 'Lecture 3.2', 'error')]
    publish([otherJob('Lecture 3.2')], [])
    render(tree(false, false))
    const [first, second] = screen.getAllByRole('button', { name: /Retry/ })
    fireEvent.click(first)
    expect(hook.retryClip).toHaveBeenCalledTimes(1)
    fireEvent.click(second)
    expect(message()).toContain('Another download into Lecture 3.2')
    expect(hook.retryClip).toHaveBeenCalledTimes(1)
    fireEvent.click(button(SUBMIT))
    expect(hook.retryClip).toHaveBeenCalledTimes(2)
  })
})
