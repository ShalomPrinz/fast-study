import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { i18n } from '@lingui/core'
import { I18nProvider } from '@lingui/react'
import { describe, expect, it, vi } from 'vitest'
import { messages } from '@/locales/en/messages.po'
import UpdateSetting from '@/screens/UpdateSetting'
import UpdateSheet from '@/screens/UpdateSheet'
import { createGateway, GATEWAY_APP_UNAVAILABLE, type InstallOutcome } from './gateway'
import { apk, createFakeGateway, failure, fakeInstaller, type FakeRoute } from './fakeGateway'
import { createUpdater, DEV_VERSION, isNewer } from './update'

describe('isNewer', () => {
  it('compares the numbers, not the text', () => {
    expect(isNewer('1.2.3', '1.3.0')).toBe(true)
    expect(isNewer('1.9.0', '1.10.0')).toBe(true)
  })

  it('is false for the same version and an older desktop, which Android would refuse to install', () => {
    expect(isNewer('1.2.3', '1.2.3')).toBe(false)
    expect(isNewer('1.3.0', '1.2.3')).toBe(false)
  })

  it('is false for a dev build and an unknown version on either side', () => {
    expect(isNewer(DEV_VERSION, '1.2.3')).toBe(false)
    expect(isNewer(null, '1.2.3')).toBe(false)
    expect(isNewer('1.2.3', undefined)).toBe(false)
    expect(isNewer('1.2.3', '')).toBe(false)
    expect(isNewer('1.2.3', 'garbage')).toBe(false)
    expect(isNewer('1.2.3', 7)).toBe(false)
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

i18n.loadAndActivate({ locale: 'en', messages })

const render = (element: ReactNode) =>
  renderToStaticMarkup(createElement(I18nProvider, { i18n }, element))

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
  it('downloads nothing until the user installs', async () => {
    const { fake, gateway, updater } = setup(() => apk())
    await updater.check('1.1.0')
    expect(updater.getState()).toEqual({ kind: 'available' })
    expect(updater.takeOffer()).toBe(true)
    expect(fake.requests).toHaveLength(0)
    await expect(updater.install(gateway)).resolves.toBe(true)
    expect(fake.requests).toHaveLength(1)
  })

  it('offers each desktop version once', async () => {
    const { updater } = setup(() => apk())
    expect(updater.takeOffer()).toBe(false)
    await updater.check('1.1.0')
    expect(updater.takeOffer()).toBe(true)
    await updater.check('1.1.0')
    expect(updater.takeOffer()).toBe(false)
    // Announced, as the app asks for the offer on a change.
    const listener = vi.fn()
    updater.subscribe(listener)
    await updater.check('1.2.0')
    expect(listener).toHaveBeenCalled()
    expect(updater.takeOffer()).toBe(true)
  })

  it('has nothing to offer or install at the same version', async () => {
    const { fake, gateway, updater } = setup(() => apk())
    await updater.check('1.0.0')
    expect(updater.getState()).toEqual({ kind: 'current' })
    expect(updater.takeOffer()).toBe(false)
    await expect(updater.install(gateway)).resolves.toBe(false)
    expect(fake.requests).toHaveLength(0)
  })

  it('stays available once the installer opened, which may be cancelled there', async () => {
    const { gateway, updater } = setup(() => apk())
    await updater.check('1.1.0')
    updater.takeOffer()
    await updater.install(gateway)
    expect(updater.getState()).toEqual({ kind: 'available' })
    expect(updater.takeOffer()).toBe(false)
  })

  // Android silently blocks an installer opened from the background, and the plugin still says `installing`.
  it('leaves Settings as the way back to an installer that never showed', async () => {
    const { fake, gateway, updater } = setup(() => apk())
    await updater.check('1.1.0')
    updater.takeOffer()
    await expect(updater.install(gateway)).resolves.toBe(true)
    const state = updater.getState()
    expect(state).toEqual({ kind: 'available' })

    const onOpen = vi.fn()
    UpdateSetting({ state, onOpen }).props.onClick()
    expect(onOpen).toHaveBeenCalled()
    expect(render(createElement(UpdateSetting, { state, onOpen }))).toContain(
      'A new version is ready',
    )
    const sheet = createElement(UpdateSheet, { state, onInstall: () => {}, onClose: () => {} })
    expect(render(sheet)).toMatch(/<button[^>]*>Install<\/button>/)

    await expect(updater.install(gateway)).resolves.toBe(true)
    expect(fake.requests).toHaveLength(2)
  })

  it('shows a failure, which another install retries and another check forgets', async () => {
    const { fake, gateway, updater } = setup(() => apk())
    await updater.check('1.1.0')
    fake.offline = true
    await expect(updater.install(gateway)).resolves.toBe(false)
    expect(updater.getState()).toEqual({ kind: 'failed' })
    await updater.check('1.1.0')
    expect(updater.getState()).toEqual({ kind: 'available' })
    await updater.install(gateway)
    fake.offline = false
    await expect(updater.install(gateway)).resolves.toBe(true)
  })

  it('fails when the desktop has no APK', async () => {
    const { gateway, updater } = setup(() => failure(404, GATEWAY_APP_UNAVAILABLE))
    await updater.check('1.1.0')
    await updater.install(gateway)
    expect(updater.getState()).toEqual({ kind: 'failed' })
  })

  it('waits for another install after the install permission is asked for', async () => {
    const { fake, gateway, updater } = setup(() => apk(), 'permission_needed')
    await updater.check('1.1.0')
    await expect(updater.install(gateway)).resolves.toBe(false)
    expect(updater.getState()).toEqual({ kind: 'permission' })
    expect(fake.requests).toHaveLength(1)
    await updater.install(gateway)
    expect(fake.requests).toHaveLength(2)
  })

  it('shows downloading while the install runs, and runs one at a time', async () => {
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    const installApp = vi.fn(async () => {
      await held
      return 'installing' as const
    })
    const updater = createUpdater(async () => '1.0.0')
    await updater.check('1.1.0')
    const first = updater.install({ installApp })
    expect(updater.getState()).toEqual({ kind: 'downloading' })
    await expect(updater.install({ installApp })).resolves.toBe(false)
    await updater.check('1.0.0')
    expect(updater.getState()).toEqual({ kind: 'downloading' })
    release()
    await expect(first).resolves.toBe(true)
    expect(installApp).toHaveBeenCalledTimes(1)
  })
})
