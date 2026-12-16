import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GATEWAY_OFFLINE, GatewayError } from './gateway'
import { createFakeGateway, failure, json } from './fakeGateway'
import { loadPairing, pair, parsePairingQr, type PairingQr } from './pairing'

const store = vi.hoisted(() => new Map<string, string>())
vi.mock('./native', () => ({
  Companion: {
    secureGet: async ({ key }: { key: string }) => ({ value: store.get(key) ?? null }),
    secureSet: async ({ key, value }: { key: string; value: string }) => void store.set(key, value),
    secureRemove: async ({ key }: { key: string }) => void store.delete(key),
  },
}))

const FINGERPRINT = Array.from({ length: 32 }, (_, i) =>
  (i * 7).toString(16).padStart(2, '0'),
).join(':')

const VALID = {
  v: 1,
  code: 'abc_DEF-123',
  port: 48211,
  fingerprint: FINGERPRINT.toUpperCase(),
  addresses: ['192.168.1.5', '10.0.0.7'],
}

describe('parsePairingQr', () => {
  it('reads a valid code', () => {
    expect(parsePairingQr(JSON.stringify(VALID))).toEqual({
      code: VALID.code,
      port: VALID.port,
      fingerprint: VALID.fingerprint,
      addresses: VALID.addresses,
    })
  })

  it('ignores extra fields and upper-cases the fingerprint', () => {
    const qr = parsePairingQr(
      JSON.stringify({ ...VALID, fingerprint: FINGERPRINT.toLowerCase(), expiresAt: 1 }),
    )
    expect(qr).not.toHaveProperty('expiresAt')
    expect(qr?.fingerprint).toBe(VALID.fingerprint)
  })

  it.each([
    ['not JSON', 'https://example.com'],
    ['a JSON scalar', '42'],
    ['null', 'null'],
    ['another version', JSON.stringify({ ...VALID, v: 2 })],
    ['no version', JSON.stringify({ ...VALID, v: undefined })],
    ['an empty code', JSON.stringify({ ...VALID, code: '' })],
    ['a code outside base64url', JSON.stringify({ ...VALID, code: 'a+b/c=' })],
    ['a short fingerprint', JSON.stringify({ ...VALID, fingerprint: 'AB:CD' })],
    ['a fingerprint without colons', JSON.stringify({ ...VALID, fingerprint: 'AB'.repeat(32) })],
    ['a non-integer port', JSON.stringify({ ...VALID, port: 80.5 })],
    ['a port out of range', JSON.stringify({ ...VALID, port: 70000 })],
    ['a port as text', JSON.stringify({ ...VALID, port: '48211' })],
    ['no addresses', JSON.stringify({ ...VALID, addresses: [] })],
    ['addresses not a list', JSON.stringify({ ...VALID, addresses: '192.168.1.5' })],
    ['a hostname address', JSON.stringify({ ...VALID, addresses: ['desktop.local'] })],
    ['an address out of range', JSON.stringify({ ...VALID, addresses: ['192.168.1.300'] })],
  ])('refuses %s', (_, text) => {
    expect(parsePairingQr(text)).toBeNull()
  })
})

describe('pair', () => {
  const qr: PairingQr = {
    code: 'pair-code',
    port: 48211,
    fingerprint: VALID.fingerprint,
    addresses: ['10.0.0.1', '10.0.0.2'],
  }

  beforeEach(() => store.clear())

  // A transport where `down` hosts fail in transit, the rest served by the fake.
  function transport(routes: Parameters<typeof createFakeGateway>[0]['routes'], down: string[]) {
    const fake = createFakeGateway({ routes })
    const fetchFor = vi.fn((_pin: string): typeof fetch => async (input, init) => {
      const host = new URL(new Request(input, init).url).hostname
      if (down.includes(host)) throw new TypeError('Failed to fetch')
      return fake.fetch(input, init)
    })
    return { fake, fetchFor }
  }

  it('moves past an address that fails in transit and keeps the one that answered', async () => {
    const { fake, fetchFor } = transport(
      { 'POST /pair': () => json({ deviceId: 'dev-1', token: 'tok-1' }) },
      ['10.0.0.1'],
    )
    const pairing = await pair(qr, 'Pixel 9', fetchFor)
    expect(pairing).toEqual({
      port: 48211,
      addresses: ['10.0.0.2', '10.0.0.1'],
      fingerprint: VALID.fingerprint,
      token: 'tok-1',
      deviceId: 'dev-1',
    })
    expect(fetchFor).toHaveBeenCalledWith(VALID.fingerprint)
    expect(fake.requests[0].url).toBe('https://10.0.0.2:48211/pair')
    expect(await fake.requests[0].json()).toEqual({ code: 'pair-code', name: 'Pixel 9' })
    await expect(loadPairing()).resolves.toEqual(pairing)
  })

  it.each(['gateway_pairing_closed', 'gateway_pairing_code_invalid'])(
    'stops at a %s refusal',
    async (code) => {
      const { fake, fetchFor } = transport({ 'POST /pair': () => failure(403, code) }, [])
      const err = await pair(qr, 'Phone', fetchFor).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(GatewayError)
      expect((err as GatewayError).code).toBe(code)
      expect(fake.requests).toHaveLength(1)
      await expect(loadPairing()).resolves.toBeNull()
    },
  )

  it('reports offline when no address answers', async () => {
    const { fetchFor } = transport({}, qr.addresses)
    const err = await pair(qr, 'Phone', fetchFor).catch((e: unknown) => e)
    expect((err as GatewayError).code).toBe(GATEWAY_OFFLINE)
    await expect(loadPairing()).resolves.toBeNull()
  })
})
