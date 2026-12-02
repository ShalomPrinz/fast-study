// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import ExtractorHeader from './ExtractorHeader'

const { generate } = vi.hoisted(() => ({ generate: vi.fn() }))
vi.mock('@/services/toaster', () => ({ toastInitResult: vi.fn() }))
vi.mock('@/shared/utils/failure', () => ({ toastFailure: vi.fn() }))
vi.mock('@/shared/contexts/CourseTreeContext', () => ({
  useCourseTreeContext: () => ({ courses: [] }),
}))
vi.mock('@/features/course-overview/contexts/CourseOverviewContext', () => ({
  useCourseOverview: () => ({
    course: 'c',
    files: [],
    meta: {},
    status: { running: false, extractors: {}, notices: [] },
    generate,
  }),
}))
vi.mock('@/features/course-overview/contexts/ExtractorContext', () => ({
  useExtractor: () => ({
    extractor: { slug: 's', title: 'S', phases: [] },
    expanded: false,
    toggleExpanded: () => {},
    confirmRegenerate: () => {},
  }),
}))

describe('ExtractorHeader', () => {
  it('row Generate resumes: skipExisting, so existing outputs are never overwritten', async () => {
    generate.mockResolvedValue({ status: 'started' })
    render(<ExtractorHeader />)
    fireEvent.click(screen.getByRole('button', { name: /generate/i }))
    await waitFor(() => expect(generate).toHaveBeenCalledWith(['s'], undefined, true))
  })
})
