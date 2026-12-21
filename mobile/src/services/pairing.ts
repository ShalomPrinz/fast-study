import { createGateway, GATEWAY_CERT_CHANGED, GATEWAY_OFFLINE, GatewayError } from './gateway'
import { Companion } from './native'

// The desktop's pairing QR, and the pairing the phone keeps afterwards (docs/GATEWAY.md, "Pairing").

export interface PairingQr {
  code: string
  port: number
  // SHA-256 of the gateway's DER certificate, upper-case hex pairs joined by colons.
  fingerprint: string
  addresses: string[]
}

export interface Pairing {
  port: number
  // The last address that answered comes first.
  addresses: string[]
  fingerprint: string
  token: string
  deviceId: string
}

// Builds the transport for one pinned certificate; the app's is createPinnedFetch.
export type FetchFor = (fingerprint: string) => typeof fetch

const STORAGE_KEY = 'pairing'
const PAIR_PATH = '/pair'
const CODE = /^[A-Za-z0-9_-]+$/
const FINGERPRINT = /^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/i
const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/

// The QR's JSON `{v: 1, code, port, fingerprint, addresses}`, extra fields ignored; null for anything
// that is not a FastStudy pairing code.
export function parsePairingQr(text: string): PairingQr | null {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object') return null
  const { v, code, port, fingerprint, addresses } = raw as Record<string, unknown>
  if (v !== 1) return null
  if (typeof code !== 'string' || !CODE.test(code)) return null
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) return null
  if (typeof fingerprint !== 'string' || !FINGERPRINT.test(fingerprint)) return null
  if (!Array.isArray(addresses) || addresses.length === 0) return null
  if (!addresses.every((a) => typeof a === 'string' && IPV4.test(a))) return null
  return { code, port, fingerprint: fingerprint.toUpperCase(), addresses: addresses as string[] }
}

export function baseUrlOf(address: string, port: number): string {
  return `https://${address}:${port}`
}

// Tries each address in order and keeps the first that answers. A refusal (closed pairing, wrong
// code) stops there; an address that fails in transit, or serves another cert, moves on.
export async function pair(qr: PairingQr, name: string, fetchFor: FetchFor): Promise<Pairing> {
  let last: GatewayError | null = null
  for (const address of qr.addresses) {
    const gateway = createGateway({
      baseUrl: baseUrlOf(address, qr.port),
      token: '',
      fetch: fetchFor(qr.fingerprint),
    })
    try {
      const { deviceId, token } = await gateway.post<{ deviceId: string; token: string }>(
        PAIR_PATH,
        { code: qr.code, name },
      )
      const pairing: Pairing = {
        port: qr.port,
        addresses: [address, ...qr.addresses.filter((a) => a !== address)],
        fingerprint: qr.fingerprint,
        token,
        deviceId,
      }
      await savePairing(pairing)
      return pairing
    } catch (err) {
      if (!(err instanceof GatewayError)) throw err
      if (err.code !== GATEWAY_OFFLINE && err.code !== GATEWAY_CERT_CHANGED) throw err
      last = err
    }
  }
  throw new GatewayError('No address of the pairing code answered', GATEWAY_OFFLINE, {
    detail: last?.params.detail ?? last?.message ?? '',
  })
}

export async function savePairing(pairing: Pairing): Promise<void> {
  await Companion.secureSet({ key: STORAGE_KEY, value: JSON.stringify(pairing) })
}

// The saved pairing, or null when none is kept or it no longer reads.
export async function loadPairing(): Promise<Pairing | null> {
  const { value } = await Companion.secureGet({ key: STORAGE_KEY })
  if (!value) return null
  try {
    const pairing = JSON.parse(value) as Pairing
    return pairing.token && pairing.addresses?.length ? pairing : null
  } catch {
    return null
  }
}

export async function forgetPairing(): Promise<void> {
  await Companion.secureRemove({ key: STORAGE_KEY })
}
