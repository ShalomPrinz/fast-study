import { registerPlugin, type PluginListenerHandle } from '@capacitor/core'

// The app's own Android plugin (android/…/CompanionPlugin.java): QR scan, Keystore-backed storage,
// HTTPS pinned to the desktop's certificate, and what is shared into the app. Rejections carry a `code`.

// `scanQr`'s and `pickFiles`' rejection when the user backs out, and `upload`'s once cancelled.
export const SCAN_CANCELLED = 'cancelled'

// A file the user shared or picked; the page holds only its id, which `upload` sends by.
export interface PhoneFile {
  id: string
  name: string | null
  // Bytes, and the provider's mime type; null when the provider does not say.
  size: number | null
  type: string | null
}

export interface UploadProgress {
  id: string
  sent: number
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
  // The last share, once: a text or files; taking it clears it. A `shared` event says one arrived.
  takeShared(): Promise<{ text?: string | null; files?: PhoneFile[] | null }>
  addListener(event: 'shared', listener: () => void): Promise<PluginListenerHandle>
  // Android's file picker, several files allowed.
  pickFiles(): Promise<{ files: PhoneFile[] }>
  // Streams the file as the request's chunked body; resolves like `request`.
  upload(
    options: Omit<NativeRequest, 'body' | 'binary'> & { id: string; fileId: string },
  ): Promise<NativeResponse>
  cancelUpload(options: { id: string }): Promise<void>
  addListener(
    event: 'uploadProgress',
    listener: (data: UploadProgress) => void,
  ): Promise<PluginListenerHandle>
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
