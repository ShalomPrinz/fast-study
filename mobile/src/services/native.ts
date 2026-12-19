import { registerPlugin, type PluginListenerHandle } from '@capacitor/core'

// The app's own Android plugin (android/…/CompanionPlugin.java): QR scan, Keystore-backed storage,
// HTTPS pinned to the desktop's certificate, and installing the desktop's APK. Rejections carry a `code`.

// `scanQr`'s rejection when the user backs out of the scanner.
export const SCAN_CANCELLED = 'cancelled'

export interface NativeResponse {
  status: number
  // Lower-cased names.
  headers: Record<string, string>
  body: string
}

export interface NativeRequest {
  url: string
  method: string
  headers: Record<string, string>
  body?: string
  // The certificate's SHA-256, hex with or without colons, any case.
  pin: string
  // A 2xx body comes back base64, for bytes such as an image; any other status stays text.
  binary?: boolean
}

export interface StreamData {
  id: string
  chunk: string
}

// `error` and `code` are set only when the stream broke rather than ended or was closed.
export interface StreamEnd {
  id: string
  error?: string
  code?: string
}

export interface CompanionPlugin {
  scanQr(): Promise<{ value: string }>
  secureGet(options: { key: string }): Promise<{ value?: string | null }>
  secureSet(options: { key: string; value: string }): Promise<void>
  secureRemove(options: { key: string }): Promise<void>
  request(options: NativeRequest): Promise<NativeResponse>
  // Resolves on the response head; a 2xx body follows as `streamData` events, any other comes in `body`.
  openStream(
    options: Omit<NativeRequest, 'body' | 'method'> & { id: string },
  ): Promise<Omit<NativeResponse, 'body'> & { body?: string }>
  closeStream(options: { id: string }): Promise<void>
  // Closes every open stream, a reloaded page's leftovers included.
  closeAllStreams(): Promise<void>
  deviceName(): Promise<{ name: string }>
  // The installed app's versionName, e.g. `1.4.2`; a dev build is `0.0.0`.
  appVersion(): Promise<{ version: string }>
  // Downloads the APK over the same pinned TLS as `request` into the cache and opens Android's
  // installer. Without the "install unknown apps" grant it opens that setting instead and resolves
  // `permission_needed`. A non-2xx resolves its status and text body, installing nothing.
  installApk(options: Omit<NativeRequest, 'body' | 'method' | 'binary'>): Promise<{
    status: number
    headers: Record<string, string>
    body?: string
    outcome?: 'installing' | 'permission_needed'
  }>
  addListener(
    event: 'streamData',
    listener: (data: StreamData) => void,
  ): Promise<PluginListenerHandle>
  addListener(
    event: 'streamEnd',
    listener: (data: StreamEnd) => void,
  ): Promise<PluginListenerHandle>
}

export const Companion = registerPlugin<CompanionPlugin>('Companion')
