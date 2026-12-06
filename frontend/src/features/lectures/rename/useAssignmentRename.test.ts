// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useAssignmentRename } from './useAssignmentRename'

const { renameAssignment, refreshUntil, onSelect, state } = vi.hoisted(() => ({
  renameAssignment: vi.fn(),
  refreshUntil: vi.fn(),
  onSelect: vi.fn(),
  state: { status: null as unknown, jobs: [] as unknown[] },
}))
vi.mock('@/services/database', () => ({ renameAssignment }))
vi.mock('@/shared/utils/failure', () => ({ toastFailure: vi.fn() }))
vi.mock('@/shared/contexts/CourseTreeContext', () => ({
  useCourseTreeContext: () => ({ refreshUntil }),
}))
vi.mock('@/shared/contexts/RunnerStatusContext', () => ({
  useRunnerStatus: () => ({ status: state.status }),
}))
vi.mock('react-router-dom', () => ({ useNavigate: () => onSelect }))
vi.mock('@/shared/contexts/DownloadJobsContext', () => ({ useCourseJobs: () => state.jobs }))

beforeEach(() => {
  vi.clearAllMocks()
  state.status = null
  state.jobs = []
  refreshUntil.mockResolvedValue(undefined)
})

describe('useAssignmentRename', () => {
  it('renames, then moves the open page to the folder the database answered with', async () => {
    renameAssignment.mockResolvedValue('New')
    const { result } = renderHook(() => useAssignmentRename('C', 'Old', true))
    act(() => result.current.actions.start())
    expect(result.current.edit.value).toBe('Old')
    act(() => result.current.edit.setValue(' New '))
    await act(() => result.current.actions.commit())
    expect(renameAssignment).toHaveBeenCalledWith('C', 'Old', 'New')
    expect(onSelect).toHaveBeenCalledWith(expect.stringContaining('New'), { replace: true })
    expect(result.current.renaming).toBe(false)
  })

  it('does not navigate when the assignment is not the open page', async () => {
    renameAssignment.mockResolvedValue('New')
    const { result } = renderHook(() => useAssignmentRename('C', 'Old', false))
    act(() => result.current.actions.start())
    act(() => result.current.edit.setValue('New'))
    await act(() => result.current.actions.commit())
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('skips an unchanged or empty name', async () => {
    const { result } = renderHook(() => useAssignmentRename('C', 'Old', true))
    act(() => result.current.actions.start())
    await act(() => result.current.actions.commit())
    expect(renameAssignment).not.toHaveBeenCalled()
  })

  it('will not open while a guide run holds the assignment', () => {
    state.status = {
      inFlight: [{ course: 'C', lecture: 'Old', kind: 'assignment' }],
      queue: [],
      overviewRunning: [],
    }
    const { result } = renderHook(() => useAssignmentRename('C', 'Old', true))
    expect(result.current.locked).toBe(true)
    act(() => result.current.actions.start())
    expect(result.current.renaming).toBe(false)
  })

  it('will not open while a download into it runs', () => {
    state.jobs = [{ course: 'C', lecture: 'Old', media: 'assignment', status: 'running' }]
    const { result } = renderHook(() => useAssignmentRename('C', 'Old', true))
    expect(result.current.locked).toBe(true)
  })

  it('cancel closes without renaming', () => {
    const { result } = renderHook(() => useAssignmentRename('C', 'Old', true))
    act(() => result.current.actions.start())
    act(() => result.current.actions.cancel())
    expect(result.current.renaming).toBe(false)
    expect(renameAssignment).not.toHaveBeenCalled()
  })
})
