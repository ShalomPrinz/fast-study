import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  canPairPhones,
  installUrl,
  listPhones,
  pairPhone,
  phonesAvailable,
  sendPhonesLanguage,
  subscribePhones,
} from './phones'

afterEach(() => vi.unstubAllGlobals())

const bridge = (faststudy: object) => vi.stubGlobal('window', { faststudy })

const phones = (over: object = {}) => ({
  list: vi.fn().mockResolvedValue([]),
  pair: vi.fn(),
  cancelPairing: vi.fn().mockResolvedValue(undefined),
  revoke: vi.fn().mockResolvedValue(undefined),
  subscribe: vi.fn(() => () => {}),
  setLanguage: vi.fn(),
  ...over,
})

describe('installUrl', () => {
  it('pins the APK to this release when packaged', () => {
    bridge({ packaged: true, version: '2.3.1' })
    expect(installUrl()).toBe(
      'https://github.com/ShalomPrinz/fast-study/releases/download/v2.3.1/FastStudy-Companion.apk',
    )
  })

  it('takes the newest release unpackaged, where the version is no release', () => {
    bridge({ packaged: false, version: '2.3.1' })
    expect(installUrl()).toBe(
      'https://github.com/ShalomPrinz/fast-study/releases/latest/download/FastStudy-Companion.apk',
    )
  })

  it('takes the newest release with no bridge at all', () => {
    expect(installUrl()).toBe(
      'https://github.com/ShalomPrinz/fast-study/releases/latest/download/FastStudy-Companion.apk',
    )
  })
})

describe('without the gateway bridge', () => {
  it('reports the section unavailable and every call as a harmless no-op', async () => {
    bridge({ packaged: true, version: '1.0.0' })
    expect(phonesAvailable()).toBe(false)
    await expect(listPhones()).resolves.toEqual([])
    expect(subscribePhones(vi.fn())).toBeTypeOf('function')
    expect(() => sendPhonesLanguage('he')).not.toThrow()
    await expect(pairPhone()).rejects.toThrow()
  })

  it('is unavailable in browser dev, where `window` has no bridge', () => {
    expect(phonesAvailable()).toBe(false)
  })
})

describe('canPairPhones', () => {
  it('is false only when the launcher says the keystore is missing', () => {
    bridge({ phones: phones(), checks: { secureStorage: false } })
    expect(canPairPhones()).toBe(false)
    bridge({ phones: phones(), checks: { secureStorage: true } })
    expect(canPairPhones()).toBe(true)
    bridge({ phones: phones() })
    expect(canPairPhones()).toBe(true)
  })
})

describe('pairPhone', () => {
  it('resolves the pairing as the bridge answers it', async () => {
    const pairing = { qr: '{"v":1}', expiresAt: 123 }
    bridge({ phones: phones({ pair: vi.fn().mockResolvedValue(pairing) }) })
    await expect(pairPhone()).resolves.toEqual(pairing)
  })

  it("keeps a refusal's code and carries its reason verbatim as the detail", async () => {
    const refusal = Object.assign(new Error('listen EADDRINUSE 0.0.0.0:41234'), {
      code: 'gateway_pair_failed',
    })
    bridge({ phones: phones({ pair: vi.fn().mockRejectedValue(refusal) }) })
    await expect(pairPhone()).rejects.toMatchObject({
      message: 'listen EADDRINUSE 0.0.0.0:41234',
      code: 'gateway_pair_failed',
      params: { detail: 'listen EADDRINUSE 0.0.0.0:41234' },
    })
  })
})
