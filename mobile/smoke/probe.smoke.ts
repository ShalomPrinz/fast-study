import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { join } from 'node:path'
import { adb, APP_ID, attach, focusedWindow, launch, quietSystemDialogs, resetApp, screenshot, shareText, tapText, type Page } from './device'
import { probe, startSmokeGateway, type SmokeGateway } from './fakeServer'

const SHOTS = process.env.SMOKE_SCREENS ?? join(process.cwd(), 'smoke-screens')
const count = (s: string) => `document.querySelectorAll(${JSON.stringify(s)}).length`
const click = (s: string) => `(document.querySelector(${JSON.stringify(s)}).click(), true)`
const tab = (n: number) => click(`.bottombar__tab:nth-child(${n})`)
const SHEET = count('dialog.sheet[open]')
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const apks = () => gateway.served.filter((r) => r.endsWith('app.apk')).length
let gateway: SmokeGateway
beforeAll(async () => {
  gateway = await startSmokeGateway()
  await quietSystemDialogs()
})
afterAll(() => gateway?.close())

describe.sequential.each([
  { locale: 'he', tag: 'he-IL' },
  { locale: 'en', tag: 'en-US' },
])('$locale', ({ locale, tag }) => {
  let page: Page
  const shot = async (name: string) => {
    await sleep(900)
    await screenshot(SHOTS, `${locale}-${name}`)
  }
  const text = () => page.eval<string>(`document.querySelector('.sheet')?.innerText ?? ''`)
  const failing = () =>
    onTestFailed(async () => {
      await shot('fail').catch(() => {})
      console.log(await page.eval('document.body.innerText.slice(0,500)').catch(String), gateway.served.slice(-10), page.log.slice(-20))
      console.log(/mCurrentFocus=.*/.exec(await adb('shell', 'dumpsys', 'window'))?.[0])
    })

  it('offers, waits, installs only on a tap', async () => {
    failing()
    gateway.reset()
    probe.version = '0.3.7'
    probe.fail = false
    await resetApp(tag)
    await adb('shell', 'appops', 'set', APP_ID, 'REQUEST_INSTALL_PACKAGES', 'default')
    await launch()
    page = await attach()
    await page.settle()
    await page.eval(`(() => {
      const cap = window.Capacitor
      const native = cap.nativePromise.bind(cap)
      cap.nativePromise = (plugin, method, options) =>
        plugin === 'Companion' && method === 'scanQr'
          ? Promise.resolve({ value: ${JSON.stringify(gateway.qr('10.0.2.2'))} })
          : native(plugin, method, options)
      document.querySelector('.screen--pair .button--primary').click()
      return true
    })()`)
    await page.waitFor(`${count('.current')} && ${SHEET}`)
    await shot('1-offer')
    await sleep(3000)
    expect(apks()).toBe(0)
    // Not now: the app is as usable as before.
    await page.eval(click('.sheet__later'))
    await page.waitFor(`!${count('.sheet')}`)
    await shot('1b-after-not-now')
    await page.eval(tab(4))
    await page.waitFor(count('.update-row__state--new'))
    await shot('2-settings-update-ready')
    // Android's back closes the sheet and stays on Settings.
    await page.eval(click('.update-row'))
    await page.waitFor(SHEET)
    await adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
    await page.waitFor(`!${count('.sheet')} && ${count('.update-row')}`)
    // A tap on the dimmed page closes it too.
    await page.eval(click('.update-row'))
    await page.waitFor(SHEET)
    await sleep(600)
    await adb('shell', 'input', 'tap', '500', '500')
    await page.waitFor(`!${count('.sheet')} && ${count('.update-row')}`)
    expect(apks()).toBe(0)
  })

  it('shows the failure, the download and the permission', async () => {
    failing()
    probe.fail = true
    await page.eval(click('.update-row'))
    await page.waitFor(SHEET)
    await page.eval(click('.sheet .button--primary'))
    await page.waitFor(`${count('.sheet .button')} === 2 && !${count('.sheet__later')}`)
    await shot('5-failed')
    probe.fail = false
    let release!: () => void
    probe.hold = new Promise((r) => (release = r))
    await page.eval(click('.sheet .button--primary'))
    await page.waitFor(count('.sheet__progress'))
    await shot('4-downloading')
    probe.hold = null
    release()
    await focusedWindow(/settings/i)
    await shot('6-android-allow')
    await adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
    await focusedWindow(/companion/)
    await page.waitFor(`${SHEET} && ${count('.sheet__later')}`)
    const before = apks()
    await shot('7-permission')
    await sleep(2000)
    // Back without allowing opens nothing again.
    expect(apks()).toBe(before)
    console.log(locale, 'permission:', await text())
  })

  it('hides under a share and comes back after it', async () => {
    failing()
    await shareText('https://example.com/lecture')
    await page.waitFor(`${count('.sheet')} === 0`)
    await shot('8-share-over')
    console.log(locale, 'share:', await page.eval('document.querySelector(".app").innerText.slice(0,200)'))
    const buttons = await page.eval<string>(`JSON.stringify([...document.querySelectorAll('button')].map((b) => b.innerText + '|' + b.className))`)
    console.log(buttons)
    await page.eval(`([...document.querySelectorAll('button')].find((b) => ['סגירה','ביטול','Close','Cancel'].includes(b.innerText.trim())).click(), true)`)
    await page.waitFor(SHEET)
  })

  it('opens Android’s installer once allowed, and keeps the offer after a cancel', async () => {
    failing()
    await adb('shell', 'appops', 'set', APP_ID, 'REQUEST_INSTALL_PACKAGES', 'allow')
    await sleep(1500)
    await page.eval(click('.sheet .button--primary'))
    await focusedWindow(/packageinstaller/i)
    await sleep(2500)
    await shot('9-android-installer')
    await adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
    await focusedWindow(/companion/)
    await page.waitFor(`!${count('.sheet')} && ${count('.update-row__state--new')}`)
    await shot('9b-after-cancel')
  })

  it('offers again when the computer gets a newer version, and says so when there is none', async () => {
    failing()
    probe.version = '0.3.8'
    gateway.down = true
    await page.waitFor(`${count('.screen--offline')}`, 90_000)
    gateway.down = false
    await page.eval(click('.screen--offline .button--primary'))
    await page.waitFor(SHEET, 30_000)
    await page.eval(click('.sheet__later'))
    probe.version = '0.3.6'
    gateway.down = true
    await page.waitFor(`${count('.screen--offline')}`, 90_000)
    gateway.down = false
    await page.eval(click('.screen--offline .button--primary'))
    await page.waitFor(count('.bottombar'), 30_000)
    await sleep(1500)
    expect(await page.eval(count('.sheet'))).toBe(0)
    await page.eval(tab(4))
    await page.waitFor(`${count('.update-row')} && !${count('.update-row__state--new')}`)
    await shot('3-settings-up-to-date')
    await page.eval(click('.update-row'))
    await page.waitFor(SHEET)
    await shot('3b-sheet-up-to-date')
    page.close()
  })

  it('installs over the old version for real', async () => {
    onTestFailed(async () => { await shot('fail-install').catch(() => {}) })
    probe.version = '0.3.7'
    await adb('shell', 'am', 'force-stop', APP_ID)
    await launch()
    page = await attach()
    await page.settle()
    await page.waitFor(SHEET, 30_000)
    await page.eval(click('.sheet .button--primary'))
    await focusedWindow(/packageinstaller/i)
    await tapText(locale === 'he' ? 'Update' : 'Update')
    let name = ''
    for (let i = 0; i < 60 && !name.includes('0.3.7'); i++) {
      await sleep(1000)
      name = await adb('shell', `dumpsys package ${APP_ID} | grep versionName`)
    }
    console.log(locale, name)
    expect(name).toContain('0.3.7')
    await sleep(1500)
    await shot('9c-android-installed')
    // Back to the old one for the next language.
    await adb('install', '-r', '-d', '../mobile/android/app/build/outputs/apk/debug/app-debug.apk')
  })
})
