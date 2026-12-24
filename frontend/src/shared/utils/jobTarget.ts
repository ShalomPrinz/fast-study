import type { DownloadJob } from '@/services/downloadServer'

// What of a course's tree a job's target is looked up in.
export interface TreeNames {
  lectures: readonly { name: string }[]
  recitations?: readonly { name: string }[]
  assignments?: readonly { name: string }[]
}

/** Whether the course's tree already lists what this job downloads into. */
export function isJobListed(job: DownloadJob, tree: TreeNames | undefined): boolean {
  const list =
    job.media === 'assignment'
      ? tree?.assignments
      : job.kind === 'recitation'
        ? tree?.recitations
        : tree?.lectures
  return !!list?.some((item) => item.name === job.lecture)
}
