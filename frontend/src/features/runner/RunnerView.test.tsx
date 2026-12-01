// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { render, fireEvent, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { RunnerStatus } from '@/types'
import RunnerView, { unheldGuess } from './RunnerView'

const { status, courses, trigger } = vi.hoisted(() => ({
  status: { current: null as unknown },
  courses: { current: [] as unknown[] },
  trigger: vi.fn(),
}))
vi.mock('@/shared/contexts/RunnerStatusContext', () => ({
  useRunnerStatus: () => ({ status: status.current, trigger }),
}))
vi.mock('@/shared/contexts/CourseTreeContext', () => ({
  useCourseTreeContext: () => ({ courses: courses.current }),
}))
vi.mock('@/shared/contexts/SettingsContext', () => ({
  useAutoRun: () => 'off',
  useDriveEnabled: () => false,
}))
vi.mock('@/shared/contexts/SupportedMaterialsContext', () => ({
  useSupportedMaterials: () => ({}),
}))
// The tree's file layout is notQueued's own test; here it only has to name one row with work left.
vi.mock('./utils/notQueued', async (orig) => {
  const actual = await orig<typeof import('./utils/notQueued')>()
  return {
    ...actual,
    notQueued: (_c: unknown, queue: { lecture: string }[]) =>
      queue.some((q) => q.lecture === 'L1')
        ? []
        : [{ course: 'C', lecture: 'L1', kind: 'lecture' }],
  }
})
vi.mock('@/services/backend', () => ({ moveToFront: vi.fn(), runPipeline: vi.fn() }))

describe('RunnerView', () => {
  it('lists an assignment run as a link to its page, with no action to run or move it', () => {
    status.current = {
      runner: { running: false, total: 0, done: 0, lastError: null },
      inFlight: [
        { course: 'C', lecture: 'A 1', kind: 'assignment', step: 'solution_pdf', startedAt: '' },
      ],
      queue: [],
      overviewRunning: [],
      notices: [],
      errors: {},
    } satisfies RunnerStatus
    const { container } = render(
      <MemoryRouter>
        <RunnerView />
      </MemoryRouter>,
    )
    const row = container.querySelector('.runner-row')
    expect(row?.getAttribute('href')).toBe('/course/C/assignment/A%201')
    expect(row?.textContent).toContain('Assignment · A 1')
    expect(row?.textContent).toContain('PDF')
    expect(container.querySelector('.runner-row-main, .runner-row--split')).toBeNull()
    expect(container.querySelector('.focus-card')).toBeNull()
  })

  it('moves the not-queued rows into the queue on click and drops them back once the call answers', async () => {
    let answer!: () => void
    trigger.mockReturnValue(new Promise<void>((r) => (answer = r)))
    status.current = {
      runner: { running: false, total: 0, done: 0, lastError: null },
      inFlight: [],
      queue: [],
      overviewRunning: [],
      notices: [],
      errors: {},
    } satisfies RunnerStatus
    const { container } = render(
      <MemoryRouter>
        <RunnerView />
      </MemoryRouter>,
    )
    const cards = () => container.querySelectorAll('.pipeline-card').length
    expect(cards()).toBe(1)
    fireEvent.click(screen.getByRole('button', { name: /run these now/i }))
    // The queue section now holds the row (one card), and the not-queued section is empty.
    expect(cards()).toBe(1)
    expect(screen.queryByRole('button', { name: /run these now/i })).toBeNull()
    answer()
    await screen.findByRole('button', { name: /run these now/i })
    expect(cards()).toBe(1)
  })

  it('keeps the guess when a status lands before the call answers, without doubling the row', async () => {
    let answer!: () => void
    trigger.mockReturnValue(new Promise<void>((r) => (answer = r)))
    const base = {
      runner: { running: false, total: 0, done: 0, lastError: null },
      inFlight: [],
      overviewRunning: [],
      notices: [],
      errors: {},
    }
    status.current = { ...base, queue: [] } satisfies RunnerStatus
    const ui = (
      <MemoryRouter>
        <RunnerView />
      </MemoryRouter>
    )
    const { container, rerender } = render(ui)
    const cards = () => container.querySelectorAll('.pipeline-card').length
    fireEvent.click(screen.getByRole('button', { name: /run these now/i }))
    status.current = {
      ...base,
      queue: [{ course: 'C', lecture: 'L1', kind: 'lecture' }],
    } as unknown as RunnerStatus
    rerender(ui)
    expect(screen.queryByRole('button', { name: /run these now/i })).toBeNull()
    expect(cards()).toBe(1)
    answer()
    await waitFor(() => expect(cards()).toBe(1))
  })
})

describe('unheldGuess', () => {
  const row = (lecture: string, kind = 'lecture') => ({ course: 'C', lecture, kind })
  it('drops guessed rows the queue or the runner already holds', () => {
    const guess = [row('A'), row('B'), row('C'), row('A', 'recitation')] as never
    const held = [row('A'), row('B')]
    expect(unheldGuess(guess, held)).toEqual([row('C'), row('A', 'recitation')])
  })
})
