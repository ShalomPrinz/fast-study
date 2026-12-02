import { connectionsQuiet, runtimeBridge } from '@/services/runtime'

// Which services last failed to answer, and whether the launcher saw one exit. A module store, like `events.ts`,
// because its triggers (the launcher's stopped push, a `ConnectionError`, a stream `error`/`open`) live outside React.
export interface Health {
  failed: readonly string[] // base URLs whose last outcome was a network failure
  stopped: boolean // the launcher reported an exited child; only Dismiss or a restart clears it
}

export type HealthEvent =
  | { kind: 'failed'; service: string }
  | { kind: 'answered'; service: string }
  | { kind: 'stopped' }
  | { kind: 'dismissed' }

export const HEALTHY: Health = { failed: [], stopped: false }

// Banner on while any service's last outcome is a failure (or one exited) and nobody dismissed it.
// An answer clears only its own service, so one service coming back never hides another's failure.
export function nextHealth(h: Health, e: HealthEvent): Health {
  switch (e.kind) {
    case 'failed':
      return h.failed.includes(e.service) ? h : { ...h, failed: [...h.failed, e.service] }
    case 'answered':
      return h.failed.includes(e.service)
        ? { ...h, failed: h.failed.filter((s) => s !== e.service) }
        : h
    case 'stopped':
      return h.stopped ? h : { ...h, stopped: true }
    case 'dismissed':
      return HEALTHY
  }
}

export const bannerVisible = (h: Health): boolean => h.failed.length > 0 || h.stopped

let health = HEALTHY
const listeners = new Set<() => void>()

function apply(e: HealthEvent) {
  const next = nextHealth(health, e)
  if (next === health) return
  const was = bannerVisible(health)
  health = next
  if (was !== bannerVisible(next)) for (const l of listeners) l()
}

export function subscribeServiceDown(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const serviceDownShown = (): boolean => bannerVisible(health)

/** A request or stream to `service` (its base URL) never reached it. Silent while the OS sleeps or just woke (`connectionsQuiet`). */
export function reportConnectionError(service: string, quiet = connectionsQuiet()): void {
  if (!quiet) apply({ kind: 'failed', service })
}

/** `service` sent back an HTTP response of any status (a 4xx/5xx proves it is up) or its stream opened. */
export function reportServiceAnswered(service: string): void {
  apply({ kind: 'answered', service })
}

/** The launcher saw a service exit; that is never an expected failure, so no quiet window applies. */
export function reportServiceStopped(): void {
  apply({ kind: 'stopped' })
}

/** Hides the banner until the next stopped push or `ConnectionError`. */
export function dismissServiceDown(): void {
  apply({ kind: 'dismissed' })
}

/** The Restart button exists only where the launcher can restart the services. */
export function canRestartServices(bridge = runtimeBridge()): boolean {
  return typeof bridge?.services?.restart === 'function'
}

/** Restarting kills every service, so it asks first when any pipeline run, overview generation or download is live. */
export function restartNeedsConfirm(work: {
  pipeline: boolean
  downloadJobs: boolean
  sectionRuns: boolean
}): boolean {
  return work.pipeline || work.downloadJobs || work.sectionRuns
}

runtimeBridge()?.services?.onStopped(() => reportServiceStopped())
