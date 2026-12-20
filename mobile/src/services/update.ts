import { useSyncExternalStore } from 'react'
import { GATEWAY_APP_UNAVAILABLE, GatewayError, type Gateway } from './gateway'
import { Companion } from './native'

// Keeps the app at the desktop's version: on connect, a newer desktop version downloads the APK the
// desktop bundles and opens Android's installer, once per app launch per desktop version.

// What a local build reports; it never updates itself.
export const DEV_VERSION = '0.0.0'

// `permission`: sent to the "install unknown apps" setting; the next connect or resume tries again.
export type UpdateState =
  { kind: 'idle' } | { kind: 'downloading' } | { kind: 'failed' } | { kind: 'permission' }

// The desktop version to install, or null: a dev build, an unknown version on either side, one not
// newer (Android refuses a lower versionCode), or one already tried this launch.
export function updateTarget(
  appVersion: string | null,
  desktopVersion: unknown,
  tried: ReadonlySet<string>,
): string | null {
  if (!appVersion || appVersion === DEV_VERSION) return null
  if (typeof desktopVersion !== 'string' || !desktopVersion) return null
  const app = parseVersion(appVersion)
  const desktop = parseVersion(desktopVersion)
  if (!app || !desktop || tried.has(desktopVersion)) return null
  const newer = desktop[0] - app[0] || desktop[1] - app[1] || desktop[2] - app[2]
  return newer > 0 ? desktopVersion : null
}

function parseVersion(version: string): [number, number, number] | null {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version)
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

export interface Updater {
  getState(): UpdateState
  subscribe(listener: () => void): () => void
  // Installs when `updateTarget` says so; a no-op while one runs.
  check(gateway: Gateway, desktopVersion: unknown): Promise<void>
}

// The installed app's version; null where there is no native side (a browser).
export async function nativeAppVersion(): Promise<string | null> {
  try {
    return (await Companion.appVersion()).version
  } catch {
    return null
  }
}

export function createUpdater(appVersion: () => Promise<string | null>): Updater {
  let state: UpdateState = { kind: 'idle' }
  const listeners = new Set<() => void>()
  const tried = new Set<string>()
  let version: Promise<string | null> | null = null
  let running = false

  function set(next: UpdateState) {
    state = next
    for (const listener of listeners) listener()
  }

  return {
    getState: () => state,

    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },

    async check(gateway, desktopVersion) {
      if (running) return
      running = true
      try {
        const target = updateTarget(await (version ??= appVersion()), desktopVersion, tried)
        if (!target) return
        tried.add(target)
        set({ kind: 'downloading' })
        try {
          if ((await gateway.installApp()) === 'permission_needed') {
            tried.delete(target)
            return set({ kind: 'permission' })
          }
          set({ kind: 'idle' })
        } catch (err) {
          // A desktop with no bundled APK (a dev build) is no failure.
          const unavailable = err instanceof GatewayError && err.code === GATEWAY_APP_UNAVAILABLE
          set(unavailable ? { kind: 'idle' } : { kind: 'failed' })
        }
      } finally {
        running = false
      }
    },
  }
}

export function useUpdateState(updater: Updater): UpdateState {
  return useSyncExternalStore(updater.subscribe, updater.getState)
}
