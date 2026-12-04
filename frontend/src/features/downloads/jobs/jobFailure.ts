import type { DownloadJob, FolderJob } from '@/services/downloadServer'
import type { ServiceFailure } from '@/shared/i18n/serviceErrors'
import { toastJobError } from '@/features/downloads/downloadErrors'
import { isManualJob } from '@/features/downloads/manual/ManualDownloadsContext'

// The label a failed job's toast names: the lecture, or a folder job's file name.
export function failedJobLabel(job: DownloadJob | FolderJob): string {
  return ('fileName' in job ? job.fileName : job.lecture) || 'recording'
}

// The provider's `onJobFailed`: the toast for a job that failed after load.
export function toastFailedJob(job: DownloadJob | FolderJob, failure: ServiceFailure | null): void {
  toastJobError(failedJobLabel(job), failure, isManualJob(job.id))
}
