import { describe, expect, it, vi } from 'vitest'
import {
  createGateway,
  GATEWAY_APP_UNAVAILABLE,
  type Gateway,
  type InstallOutcome,
} from './gateway'
import { apk, createFakeGateway, failure, fakeInstaller, type FakeRoute } from './fakeGateway'
import { createUpdater, DEV_VERSION, updateTarget } from './update'

describe('updateTarget', () => {
  const none = new Set<string>()

  it('installs the desktop version when it is newer', () => {
    expect(updateTarget('1.2.3', '1.3.0', none)).toBe('1.3.0')
    expect(updateTarget('1.9.0', '1.10.0', none)).toBe('1.10.0')
  })

  it('skips an older desktop, which Android would refuse to install', () => {
    expect(updateTarget('1.3.0', '1.2.3', none)).toBeNull()
    expect(updateTarget('1.2.3', 'garbage', none)).toBeNull()
  })

  it('skips the same version, a dev build, an unknown version and one tried already', () => {
    expect(updateTarget('1.2.3', '1.2.3', none)).toBeNull()
    expect(updateTarget(DEV_VERSION, '1.2.3', none)).toBeNull()
    expect(updateTarget(null, '1.2.3', none)).toBeNull()
    expect(updateTarget('1.2.3', undefined, none)).toBeNull()
    expect(updateTarget('1.2.3', '', none)).toBeNull()
    expect(updateTarget('1.2.3', 7, none)).toBeNull()
    expect(updateTarget('1.2.3', '1.3.0', new Set(['1.3.0']))).toBeNull()
  })
})

function setup(route: FakeRoute, outcome: InstallOutcome = 'installing') {
  const fake = createFakeGateway({ routes: { 'GET /gateway/app.apk': route }, token: 't' })
  const gateway = createGateway({
    baseUrl: 'https://192.168.1.5:8443',
    token: 't',
    fetch: fake.fetch,
    install: fakeInstaller(fake, outcome),
  })
  return { fake, gateway, updater: createUpdater(async () => '1.0.0') }
}

describe('the gateway app.apk route', () => {
  it('downloads with the device token and asks for an APK', async () => {
    const { fake, gateway } = setup(() => apk())
    await expect(gateway.installApp()).resolves.toBe('installing')
    const [request] = fake.requests
    expect(request.url).toBe('https://192.168.1.5:8443/gateway/app.apk')
    expect(request.headers.get('Authorization')).toBe('Bearer t')
    expect(request.headers.get('Accept')).toBe('application/vnd.android.package-archive')
  })

  it('reports a desktop with no bundled APK by its code', async () => {
    const { gateway } = setup(() => failure(404, GATEWAY_APP_UNAVAILABLE))
    await expect(gateway.installApp()).rejects.toMatchObject({ code: GATEWAY_APP_UNAVAILABLE })
  })

  it('is unavailable without an installer', async () => {
    const gateway = createGateway({ baseUrl: 'https://h:1', token: 't', fetch: vi.fn() })
    await expect(gateway.installApp()).rejects.toMatchObject({ code: GATEWAY_APP_UNAVAILABLE })
  })
})

describe('the updater', () => {
  it('installs once per desktop version', async () => {
    const { fake, gateway, updater } = setup(() => apk())
    await updater.check(gateway, '1.1.0')
    await updater.check(gateway, '1.1.0')
    expect(fake.requests).toHaveLength(1)
    expect(updater.getState()).toEqual({ kind: 'idle' })
    await updater.check(gateway, '1.2.0')
    expect(fake.requests).toHaveLength(2)
  })

  it('never downloads for the same version', async () => {
    const { fake, gateway, updater } = setup(() => apk())
    await updater.check(gateway, '1.0.0')
    expect(fake.requests).toHaveLength(0)
  })

  it('stays silent when the desktop has no APK', async () => {
    const { gateway, updater } = setup(() => failure(404, GATEWAY_APP_UNAVAILABLE))
    await updater.check(gateway, '1.1.0')
    expect(updater.getState()).toEqual({ kind: 'idle' })
  })

  it('shows a failure and does not retry it this launch', async () => {
    const { fake, gateway, updater } = setup(() => apk())
    fake.offline = true
    await updater.check(gateway, '1.1.0')
    expect(updater.getState()).toEqual({ kind: 'failed' })
    fake.offline = false
    await updater.check(gateway, '1.1.0')
    expect(fake.requests).toHaveLength(0)
  })

  it('retries after the install permission is asked for', async () => {
    const { fake, gateway, updater } = setup(() => apk(), 'permission_needed')
    await updater.check(gateway, '1.1.0')
    expect(updater.getState()).toEqual({ kind: 'permission' })
    await updater.check(gateway, '1.1.0')
    expect(fake.requests).toHaveLength(2)
  })

  it('shows downloading while the install runs, and runs one at a time', async () => {
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    const installApp = vi.fn(async () => {
      await held
      return 'installing' as const
    })
    const gateway = { installApp } as unknown as Gateway
    const updater = createUpdater(async () => '1.0.0')
    const first = updater.check(gateway, '1.1.0')
    await vi.waitFor(() => expect(updater.getState()).toEqual({ kind: 'downloading' }))
    await updater.check(gateway, '1.2.0')
    release()
    await first
    expect(installApp).toHaveBeenCalledTimes(1)
  })
})
