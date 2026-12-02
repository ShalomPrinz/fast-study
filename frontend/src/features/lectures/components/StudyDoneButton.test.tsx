// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import StudyDoneButton from './StudyDoneButton'

const { setLectureDone, toastFailure, refreshCourses } = vi.hoisted(() => ({
  setLectureDone: vi.fn(),
  toastFailure: vi.fn(),
  refreshCourses: vi.fn(async () => {}),
}))
vi.mock('@/services/database', () => ({ setLectureDone, setAssignmentDone: vi.fn() }))
vi.mock('@/shared/utils/failure', () => ({ toastFailure }))
vi.mock('@/shared/contexts/CourseTreeContext', () => ({
  useCourseTreeContext: () => ({ refreshCourses }),
}))

const pressed = () => screen.getByRole('button').getAttribute('aria-pressed')

describe('StudyDoneButton', () => {
  beforeEach(() => vi.clearAllMocks())

  it('flips before the request answers, then hands over to the refreshed tree', async () => {
    let finish!: () => void
    setLectureDone.mockReturnValue(new Promise<void>((r) => (finish = r)))
    const { rerender } = render(
      <StudyDoneButton course="c" lecture="l" kind="lecture" done={false} />,
    )
    fireEvent.click(screen.getByRole('button'))
    expect(pressed()).toBe('true')
    finish()
    await waitFor(() => expect(refreshCourses).toHaveBeenCalled())
    rerender(<StudyDoneButton course="c" lecture="l" kind="lecture" done={true} />)
    expect(pressed()).toBe('true')
  })

  it('reverts and toasts when the request fails', async () => {
    setLectureDone.mockRejectedValue(new Error('x'))
    render(<StudyDoneButton course="c" lecture="l" kind="lecture" done={false} />)
    fireEvent.click(screen.getByRole('button'))
    expect(pressed()).toBe('true')
    await waitFor(() => expect(pressed()).toBe('false'))
    expect(toastFailure).toHaveBeenCalledTimes(1)
  })

  it('sends rapid clicks in order and ends on the last one', async () => {
    setLectureDone.mockResolvedValue(undefined)
    render(<StudyDoneButton course="c" lecture="l" kind="lecture" done={false} />)
    fireEvent.click(screen.getByRole('button'))
    fireEvent.click(screen.getByRole('button'))
    expect(pressed()).toBe('false')
    await waitFor(() => expect(setLectureDone).toHaveBeenCalledTimes(2))
    expect(setLectureDone.mock.calls.map((c) => c[2])).toEqual([true, false])
  })

  it('reconciles with the tree when the last click fails after an earlier one landed', async () => {
    let finish!: () => void
    refreshCourses.mockImplementation(() => new Promise<void>((r) => (finish = r)))
    setLectureDone.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('x'))
    render(<StudyDoneButton course="c" lecture="l" kind="lecture" done={false} />)
    fireEvent.click(screen.getByRole('button'))
    fireEvent.click(screen.getByRole('button'))
    await waitFor(() => expect(refreshCourses).toHaveBeenCalledTimes(1))
    // The override holds until the tree has the first click's value.
    expect(pressed()).toBe('false')
    expect(toastFailure).toHaveBeenCalledTimes(1)
    finish()
    refreshCourses.mockImplementation(async () => {})
  })
})
