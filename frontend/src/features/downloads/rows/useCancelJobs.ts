import { useState } from 'react'
import { cancelJob } from '@/services/downloadServer'
import { toast } from '@/services/toaster'
import { serviceErrorNode } from '@/shared/components/ServiceError'
import { cancelFailure } from '@/features/downloads/downloadErrors'
import type { JobProgress } from '@/shared/contexts/DownloadJobsContext'

// A row's Cancel: stops each running or queued job of the row. The jobs turn `cancelled` through
// the usual job ping, so only a real refusal toasts.
export function useCancelJobs(jobs: readonly JobProgress[], title: string) {
  const [cancelling, setCancelling] = useState(false)
  async function cancel() {
    setCancelling(true)
    const results = await Promise.allSettled(
      jobs.filter((j) => j.status === 'running').map((j) => cancelJob(j.id)),
    )
    for (const r of results) {
      if (r.status !== 'rejected') continue
      const failure = cancelFailure(r.reason)
      if (failure) toast('error', serviceErrorNode(failure, title))
    }
    setCancelling(false)
  }
  return { cancelling, cancel }
}
