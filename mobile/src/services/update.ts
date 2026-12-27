import { useSyncExternalStore } from 'react'
import type { Gateway } from './gateway'
import { Companion } from './native'

// Tells whether the desktop has a newer version of the app and offers each one once per app launch;
// only the user's Install downloads the APK the desktop bundles and opens Android's installer.

// What a local build reports; it never updates itself.
export const DEV_VERSION = '0.0.0'

// `permission`: sent to the "install unknown apps" setting; Install again goes on from there.
export type UpdateState = {
  kind: 'current' | 'available' | 'downloading' | 'failed' | 'permission'
}

// Whether the desktop's version can be installed over the app's: never for a dev build, an unknown
// version on either side, or one not newer (Android refuses a lower versionCode).
export function isNewer(appVersion: string | null, desktopVersion: unknown): boolean {
  if (!appVersion || appVersion === DEV_VERSION || typeof desktopVersion !== 'string') return false
  const app = parseVersion(appVersion)
  const desktop = parseVersion(desktopVersion)
  if (!app || !desktop) return false
  return (desktop[0] - app[0] || desktop[1] - app[1] || desktop[2] - app[2]) > 0
}

function parseVersion(version: string): [number, number, number] | null {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version)
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

export interface Updater {
  getState(): UpdateState
  subscribe(listener: () => void): () => void
  // Compares the versions, forgetting an install that failed; a no-op while one downloads.
  check(desktopVersion: unknown): Promise<void>
  // True once per desktop version while it is available: the time to offer it unasked.
  takeOffer(): boolean
  // The user's Install: true once Android's installer is open.
  install(gateway: Pick<Gateway, 'installApp'>): Promise<boolean>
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
  let state: UpdateState = { kind: 'current' }
  const listeners = new Set<() => void>()
  let version: Promise<string | null> | null = null
  // The desktop version last seen newer, and those already offered.
  let newer: string | null = null
  const offered = new Set<string>()

  function set(kind: UpdateState['kind']) {
    // A new object even for the same kind: `available` may now be of a newer version, to offer.
    state = { kind }
    for (const listener of listeners) listener()
  }

  return {
    getState: () => state,

    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },

    async check(desktopVersion) {
      const app = await (version ??= appVersion())
      if (state.kind === 'downloading') return
      newer = isNewer(app, desktopVersion) ? (desktopVersion as string) : null
      set(newer ? 'available' : 'current')
    },

    takeOffer() {
      if (state.kind !== 'available' || !newer || offered.has(newer)) return false
      offered.add(newer)
      return true
    },

    async install(gateway) {
      if (state.kind === 'downloading' || state.kind === 'current') return false
      set('downloading')
      try {
        const outcome = await gateway.installApp()
        // Still available: Android does not say when its installer is cancelled.
        set(outcome === 'installing' ? 'available' : 'permission')
        return outcome === 'installing'
      } catch {
        set('failed')
        return false
      }
    },
  }
}

export function useUpdateState(updater: Updater): UpdateState {
  return useSyncExternalStore(updater.subscribe, updater.getState)
}
