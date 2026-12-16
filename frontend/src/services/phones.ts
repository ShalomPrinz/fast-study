import { runtimeBridge, type PairedPhone } from './runtime'

// The one boundary over `window.faststudy.phones`, the launcher's LAN gateway for the Android companion
// app (electron/docs/GATEWAY.md), and over where that app is downloaded from — see docs/SETTINGS.md §Phones.

export type { PairedPhone }

/** An open pairing: `qr` is the exact string the QR encodes, `expiresAt` an ms epoch. */
export interface Pairing {
  qr: string
  expiresAt: number
}

const RELEASES = 'https://github.com/ShalomPrinz/fast-study/releases'
const APK = 'FastStudy-Companion.apk'

/** Whether this window can reach the gateway: false in browser dev and on a launcher that predates it. */
export function phonesAvailable(bridge = runtimeBridge()): boolean {
  return !!bridge?.phones
}

/** The companion APK matching this release when packaged; the newest release's otherwise. */
export function installUrl(bridge = runtimeBridge()): string {
  return bridge?.packaged && bridge.version
    ? `${RELEASES}/download/v${bridge.version}/${APK}`
    : `${RELEASES}/latest/download/${APK}`
}

/** Pairing needs the OS keystore (the gateway's key is `safeStorage` ciphertext); a missing answer means fine. */
export function canPairPhones(bridge = runtimeBridge()): boolean {
  return bridge?.checks?.secureStorage !== false
}

export async function listPhones(): Promise<PairedPhone[]> {
  return (await runtimeBridge()?.phones?.list()) ?? []
}

/** Opens a pairing. A refusal keeps its `code` and carries its reason as the `detail` param, so
 *  `ServiceError` renders the translated headline over the gateway's own words. */
export async function pairPhone(): Promise<Pairing> {
  const phones = runtimeBridge()?.phones
  if (!phones) throw new Error('The phone gateway is not available.')
  try {
    return await phones.pair()
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    const code = (e as { code?: unknown }).code
    throw Object.assign(new Error(message), {
      code: typeof code === 'string' ? code : undefined,
      params: message ? { detail: message } : null,
    })
  }
}

/** Closes the open pairing, if any; best effort, never rejects. */
export async function cancelPairing(): Promise<void> {
  try {
    await runtimeBridge()?.phones?.cancelPairing()
  } catch {
    // Nothing to undo: the pairing expires on its own.
  }
}

export async function revokePhone(id: string): Promise<void> {
  await runtimeBridge()?.phones?.revoke(id)
}

/** The device list after every pair and revoke; returns its unsubscribe (a no-op without the bridge). */
export function subscribePhones(callback: (devices: PairedPhone[]) => void): () => void {
  return runtimeBridge()?.phones?.subscribe(callback) ?? (() => {})
}

/** Tells the gateway the desktop's language, which phones read from its hello; fire-and-forget. */
export function sendPhonesLanguage(lang: 'he' | 'en'): void {
  runtimeBridge()?.phones?.setLanguage(lang)
}
