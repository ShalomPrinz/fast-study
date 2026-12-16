// Type-only so the mutual import with `settings.ts` is erased at compile time — no runtime cycle.
import type { SettingsBacking } from './settings'
import type { Kind } from '@/types'

/** What the bridge opens: a lecture file, a course `overview/` file (no `lecture`), an assignment file or one of its generated files, a course's merged PDF, or its summary PDF (`summary: true`). */
export type OpenTarget =
  | { course: string; lecture?: string; name: string; kind?: Kind }
  | { course: string; assignment: string; name: string }
  | { course: string; assignment: string; generated: string }
  | { course: string; merged: string }
  | { course: string; merged: string; summary: true }

/** The launcher's update phase; only these two cross the bridge, everything else is `null`. */
export type UpdateState = 'downloading' | 'downloaded' | null

export type PowerState = 'suspend' | 'resume'

/** A phone paired with the gateway; both times are ms epochs. */
export interface PairedPhone {
  id: string
  name: string
  pairedAt: number
  lastSeen: number
}

/** How long after a resume connection errors stay unreported, while sockets Chromium killed recover. */
export const RESUME_QUIET_MS = 5000

/** Longest a suspend hides toasts on its own: JS does not run asleep, so a missed resume must not mute a real outage. */
export const SUSPEND_QUIET_MS = 60_000

/** Whether connection errors are unreported at `now`: from a suspend (capped at `SUSPEND_QUIET_MS`) until
 *  `RESUME_QUIET_MS` after the resume. `last` is the latest power event, `null` when none ever arrived. */
export function isQuiet(last: { state: PowerState; at: number } | null, now: number): boolean {
  if (!last) return false
  const limit = last.state === 'suspend' ? SUSPEND_QUIET_MS : RESUME_QUIET_MS
  return now - last.at < limit
}

// The one place `window.faststudy` is declared: two `declare global` blocks for the same property
// do not compile, so every consumer of the Electron preload bridge reads it from here.
declare global {
  interface Window {
    faststudy?: {
      urls?: {
        backend: string
        database: string
        downloadServer: string
        autoDownloader: string
      }
      settings?: SettingsBacking
      secret?: string
      checks?: { secureStorage: boolean }
      // The installed app version and the OS language, straight from `app.getVersion()`/`getPreferredSystemLanguages()`.
      version?: string
      locale?: string
      // `app.isPackaged`; an unpackaged launcher never updates and its version is not a release.
      packaged?: boolean
      // The sidebar's update row. `restart()` resolves when the app is quitting into the update and
      // rejects on failure; a failure after the kill reloads the window, so that rejection may never arrive.
      updates?: {
        snapshot: () => Promise<UpdateState>
        subscribe: (callback: (state: UpdateState) => void) => () => void
        restart: () => Promise<void>
        // The downloaded update's bare semver, `null` before one is ready.
        version: () => Promise<string | null>
      }
      // The packaged data folder the init wall starts from (`%LOCALAPPDATA%\FastStudy\data`).
      defaultDataRoot?: string
      // The stored error-reports switch at page load, false when unset; after a save, the write answers.
      errorReports?: boolean
      // The native folder dialog, opened at `defaultPath`; `null` on cancel. Absent on older launchers.
      pickFolder?: (defaultPath?: string) => Promise<string | null>
      // The picked or dropped File's absolute path, '' when it has none; synchronous, never throws.
      // Absent in a plain browser and on older launchers.
      pathForFile?: (file: File) => string
      // OS sleep/wake pushed by the launcher; push-only, no snapshot. Absent on older launchers.
      power?: { subscribe: (callback: (state: PowerState) => void) => () => void }
      // The folder Chrome loads the extension unpacked from; `reveal()` opens it and always resolves.
      extension?: { path: string; reveal: () => Promise<void> }
      // Absent means no bridge for opening (browser dev, the harness stub). Identifiers only: `database/` resolves the path,
      // a `target` without `lecture` is an `overview/` file; calls resolve `void`, reject with an `Error` of the exact failure text.
      open?: {
        file: (target: OpenTarget) => Promise<void>
        external: (url: string | undefined) => Promise<void>
        // Windows only ("Open with…"); rejects `unsupported` elsewhere. Absent on older launchers.
        fileWith?: (target: OpenTarget) => Promise<void>
        // Shows the file in its folder. Absent on older launchers.
        reveal?: (target: OpenTarget) => Promise<void>
        // Shows an absolute local path in its folder; rejects `invalid target` for a relative or UNC path. Absent on older launchers.
        revealPath?: (path: string) => Promise<void>
      }
      // The launcher pushes the name of a service that exited after boot; `restart()` reboots all four
      // behind its boot screen and reloads the window, fire-and-forget. Absent on older launchers.
      services?: {
        onStopped: (
          callback: (name: 'database' | 'backend' | 'auto' | 'server') => void,
        ) => () => void
        restart: () => void
      }
      // `process.platform`; absent in browser dev and on an older launcher.
      platform?: string
      // Settings' Phones section over the LAN gateway; read only through `services/phones.ts`. Absent in
      // browser dev and on older launchers. `pair`, `cancelPairing` and `revoke` reject with an `Error` carrying `code`.
      phones?: {
        list: () => Promise<PairedPhone[]>
        pair: () => Promise<{ qr: string; expiresAt: number }>
        cancelPairing: () => Promise<void>
        revoke: (id: string) => Promise<void>
        subscribe: (callback: (devices: PairedPhone[]) => void) => () => void
        setLanguage: (lang: 'he' | 'en') => void
      }
    }
  }
}

/** The preload bridge, or `undefined` outside Electron. The `window` guard is load-bearing: vitest
 *  runs in the `node` environment, where the global genuinely does not exist. */
export function runtimeBridge(): Window['faststudy'] {
  return typeof window === 'undefined' ? undefined : window.faststudy
}

// Resolved synchronously at import, since every client is built at module scope and the preload runs
// before the bundle; then `VITE_*_URL` (a harness running parallel stacks), then the dev ports.
const urls = runtimeBridge()?.urls

export const BACKEND_URL =
  urls?.backend ?? import.meta.env.VITE_BACKEND_URL ?? 'http://localhost:8000'
export const DATABASE_URL =
  urls?.database ?? import.meta.env.VITE_DATABASE_URL ?? 'http://localhost:8001'
export const DOWNLOAD_SERVER_URL =
  urls?.downloadServer ?? import.meta.env.VITE_DOWNLOAD_SERVER_URL ?? 'http://localhost:3052'
export const AUTO_DOWNLOADER_URL =
  urls?.autoDownloader ?? import.meta.env.VITE_AUTO_DOWNLOADER_URL ?? 'http://localhost:3053'

// Whether this machine can keep the API keys. No bridge is browser dev, where keys go to `.env`, so
// a missing answer means a working machine — see docs/SETTINGS.md.
export const canStoreApiKeys = runtimeBridge()?.checks?.secureStorage ?? true

// Whether the launcher can switch error reporting. No field is browser dev, where nothing reports
// and the store has no such setting, so the switch is hidden there.
export const canSetErrorReports = typeof runtimeBridge()?.errorReports === 'boolean'

// The native folder dialog, or `undefined` in browser dev and on a launcher that predates it — then
// the data folder stays a typed path.
export const pickFolder = runtimeBridge()?.pickFolder

/** The sidebar's version tag: the release version when packaged, else "dev" (browser or unpackaged). */
export function versionTag(bridge = runtimeBridge()): string {
  return bridge?.packaged && bridge.version ? bridge.version : 'dev'
}

// The launch secret the services check on every request. Undefined in browser dev, where the
// services see no `FASTSTUDY_SECRET` and install no check at all — the supported dev state.
const SECRET = runtimeBridge()?.secret

/** Spreadable into any `headers` object; empty when there is no secret to send. */
export function secretHeaders(): Record<string, string> {
  return SECRET ? { 'X-FastStudy-Secret': SECRET } : {}
}

/** Native `EventSource` cannot set a header, so the SSE routes — and only they — take the
 *  secret as a query parameter, which also survives EventSource's own reconnects. */
export function withSecretParam(url: string): string {
  return SECRET ? `${url}${url.includes('?') ? '&' : '?'}secret=${encodeURIComponent(SECRET)}` : url
}

let lastPower: { state: PowerState; at: number } | null = null
runtimeBridge()?.power?.subscribe((state) => {
  lastPower = { state, at: Date.now() }
})

/** True while a suspend/resume makes a failed request expected rather than worth a toast. */
export function connectionsQuiet(): boolean {
  return isQuiet(lastPower, Date.now())
}
