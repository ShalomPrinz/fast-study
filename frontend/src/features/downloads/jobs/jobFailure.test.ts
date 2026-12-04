import { describe, it, expect } from 'vitest'
import type { DownloadJob, FolderJob } from '@/services/downloadServer'
import { failedJobLabel } from './jobFailure'

describe('failedJobLabel', () => {
  it('labels a failure by the file name for a folder job, the lecture for an app job', () => {
    expect(failedJobLabel({ id: 'a', fileName: 'Talk (2).mp4' } as FolderJob)).toBe('Talk (2).mp4')
    expect(failedJobLabel({ id: 'b', lecture: 'lecture 3' } as DownloadJob)).toBe('lecture 3')
  })
})
