import type { Gateway } from './gateway'

// The desktop's download jobs, read through the gateway's downloader routes
// (downloader/server/CLAUDE.md): `/events` pings `job:change` on every transition, `/jobs` is the list.

export const JOBS_PATH = '/downloader/jobs'
export const DOWNLOAD_EVENTS_PATH = '/downloader/events'
export const JOB_CHANGE_EVENT = 'job:change'
export const REWATCH_MS = 3000

export type JobStatus = 'queued' | 'running' | 'done' | 'error' | 'cancelled'

// The fields of a `/jobs` entry the app reads; `dest: 'folder'` jobs have no course or lecture.
export interface WireJob {
  id: string
  status: JobStatus
  dest?: 'app' | 'folder'
  course: string | null
  lecture: string | null
  // Epoch ms; null until the tool spawns.
  startedAt: number | null
  stalled: boolean
}

// What the Status screen lists: every lecture download still queued or running, plus the ones this
// phone started while the desktop keeps them (a finished one for a minute, a failed one until retried).
export function visibleJobs(jobs: WireJob[], mine: ReadonlySet<string>): WireJob[] {
  return jobs.filter(
    (job) =>
      job.dest !== 'folder' &&
      job.course !== null &&
      job.lecture !== null &&
      (job.status === 'queued' || job.status === 'running' || mine.has(job.id)),
  )
}

// Reads `/jobs` on open and on each `job:change`; a stream that ends is reopened after `rewatchMs`
// until `signal` aborts. The connection judges whether the desktop is gone; a failed read keeps the last list.
export function watchDownloads(
  gateway: Gateway,
  onJobs: (jobs: WireJob[]) => void,
  signal: AbortSignal,
  rewatchMs = REWATCH_MS,
): void {
  let fetching = false
  let again = false

  async function refresh() {
    if (fetching) {
      again = true
      return
    }
    fetching = true
    try {
      do {
        again = false
        try {
          const { jobs } = await gateway.get<{ jobs: WireJob[] }>(JOBS_PATH)
          if (!signal.aborted) onJobs(jobs)
        } catch {
          // keep the last list
        }
      } while (again && !signal.aborted)
    } finally {
      fetching = false
    }
  }

  function watch() {
    if (signal.aborted) return
    void gateway
      .events(
        DOWNLOAD_EVENTS_PATH,
        (event) => {
          if (event.event === JOB_CHANGE_EVENT) void refresh()
        },
        signal,
        () => void refresh(),
      )
      .catch(() => {})
      .then(() => {
        if (signal.aborted) return
        const timer = setTimeout(watch, rewatchMs)
        signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
      })
  }

  watch()
}
