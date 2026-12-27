import { registerPlugin, type PluginListenerHandle } from '@capacitor/core'

// The app's own Android plugin (android/…/CompanionPlugin.java): QR scan, Keystore-backed storage,
// HTTPS pinned to the desktop's certificate, what is shared into the app, uploads run by a foreground
// service (UploadService.java), installing the desktop's APK, and opening, sharing or copying a summary
// into another app. Rejections carry a `code`.

// `scanQr`'s and `pickFiles`' rejection when the user backs out.
export const SCAN_CANCELLED = 'cancelled'

// A file the user shared or picked; the page holds only its id, which an upload step sends by.
export interface PhoneFile {
  id: string
  name: string | null
  // Bytes, and the provider's mime type; null when the provider does not say.
  size: number | null
  type: string | null
}

// One pinned request of an upload job: a file's bytes as the body, `body` as text, or none.
export interface JobStep {
  url: string
  method: 'PUT' | 'POST'
  headers: Record<string, string>
  fileId?: string
  body?: string
  // A failure is ignored; `always` runs after an earlier failure or a cancel too.
  optional?: boolean
  always?: boolean
}

// The notification's words, in the app's language; Android shows them while the app is closed.
export interface JobNotice {
  channel: string
  uploading: string
  done: string
  failed: string
  cancel: string
}

export interface UploadJobStart {
  id: string
  steps: JobStep[]
  // Bytes, for the notification's bar; null draws it without one.
  total: number | null
  // The page's own, handed back as is.
  meta: string
  notice: JobNotice
}

// A job as the service holds it. A failed one carries the failing step's answer, or the transport's
// `code` (`offline`, `pin_mismatch`) when none came.
export interface UploadJob {
  id: string
  meta: string
  status: 'uploading' | 'done' | 'failed' | 'cancelled'
  sent: number
  total: number | null
  // Every file byte is sent: a cancel is ignored from here on.
  committed?: boolean
  answer?: { status: number; body: string }
  code?: string
}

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

// What the user picked in the share sheet: its own Copy, or an app. `target` is the picked entry's own name
// where it differs from the app's, such as Drive's copy to the clipboard.
export type SharePicked = { copied: true } | { app: string; name: string; target: string | null }

export interface CompanionPlugin {
  scanQr(): Promise<{ value: string }>
  secureGet(options: { key: string }): Promise<{ value?: string | null }>
  secureSet(options: { key: string; value: string }): Promise<void>
  secureRemove(options: { key: string }): Promise<void>
  request(options: NativeRequest & { id: string }): Promise<NativeResponse>
  // Drops the request running under `id`, which then rejects; none left is no error.
  cancelRequest(options: { id: string }): Promise<void>
  // Resolves on the response head; a 2xx body follows as `streamData` events, any other comes in `body`.
  openStream(
    options: Omit<NativeRequest, 'body' | 'method'> & { id: string },
  ): Promise<Omit<NativeResponse, 'body'> & { body?: string }>
  closeStream(options: { id: string }): Promise<void>
  // Closes every open stream, a reloaded page's leftovers included.
  closeAllStreams(): Promise<void>
  // Android 17+: asks for the local-network permission when not yet granted; resolves `granted` at once
  // on older Android.
  ensureLocalNetwork(): Promise<{ granted: boolean }>
  // Whether any network here can lead to the desktop: false on mobile data alone, or with no network.
  hasLan(): Promise<{ lan: boolean }>
  // A Wi-Fi came or went, or the network the app's requests go out on changed.
  addListener(event: 'networkChanged', listener: () => void): Promise<PluginListenerHandle>
  // Android's settings page for this app.
  openAppSettings(): Promise<void>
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
  // The last share, once: a text or files; taking it clears it. A `shared` event says one arrived.
  takeShared(): Promise<{ text?: string | null; files?: PhoneFile[] | null }>
  addListener(event: 'shared', listener: () => void): Promise<PluginListenerHandle>
  // Android's file picker, several files allowed.
  pickFiles(): Promise<{ files: PhoneFile[] }>
  // Starts the job in the foreground service once it holds its files (asking for notifications first on
  // Android 13+); its steps run in order, a file streamed as a chunked body. `uploadJob` events follow.
  startUploadJob(options: UploadJobStart & { pin: string }): Promise<void>
  cancelUploadJob(options: { id: string }): Promise<void>
  // Every job this run of the process started, oldest first, ended ones included.
  uploadJobs(): Promise<{ jobs: UploadJob[] }>
  // Writes the PDF (base64) to the cache and opens Android's chooser on it; rejects `no_app` when no
  // installed app opens a PDF.
  openPdf(options: { data: string; name: string }): Promise<void>
  // Shares the file (base64) as `type`: straight to `app`, a component (`no_app` once it is gone), else
  // through Android's share sheet, whose pick comes as a `sharePicked` event when `pick` is set.
  shareFile(options: {
    data: string
    name: string
    type: string
    app?: string
    pick?: boolean
  }): Promise<void>
  addListener(
    event: 'sharePicked',
    listener: (picked: SharePicked) => void,
  ): Promise<PluginListenerHandle>
  // Copies the text and, given an https `url`, opens it, in the browser or in the app that claims it.
  copyText(options: { text: string; url?: string }): Promise<void>
  addListener(event: 'uploadJob', listener: (job: UploadJob) => void): Promise<PluginListenerHandle>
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
