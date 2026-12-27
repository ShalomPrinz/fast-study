import { afterAll, beforeAll, expect, it } from 'vitest'
import { join } from 'node:path'
import { adb, APP_ID, attach, focusedWindow, launch, quietSystemDialogs, resetApp, screenshot, tapElement, type Page } from './device'
import { probe, startSmokeGateway, type SmokeGateway } from './fakeServer'

const SHOTS = process.env.SMOKE_SCREENS ?? join(process.cwd(), 'smoke-screens')
const count = (s: string) => `document.querySelectorAll(${JSON.stringify(s)}).length`
const click = (s: string) => `(document.querySelector(${JSON.stringify(s)}).click(), true)`
const tab = (n: number) => `.bottombar__tab:nth-child(${n})`
const SHEET = count('dialog.sheet[open]')
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const apks = () => gateway.served.filter((r) => r.endsWith('app.apk')).length
const back = () => adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
const focus = async () => /mCurrentFocus=.*/.exec(await adb('shell', 'dumpsys', 'window'))?.[0]
let gateway: SmokeGateway
beforeAll(async () => {
  gateway = await startSmokeGateway()
  await quietSystemDialogs()
})
afterAll(() => gateway?.close())

const bad: string[] = []
it.each([
  { locale: 'he', tag: 'he-IL' },
  { locale: 'en', tag: 'en-US' },
])('$locale', async ({ locale, tag }) => {
  let page!: Page
  const say = (...a: unknown[]) => process.stderr.write(`PROBE ${locale} ${a.map(String).join(' ')}\n`)
  const shot = async (name: string) => {
    await sleep(900)
    await screenshot(SHOTS, `${locale}-${name}`)
  }
  const step = async (name: string, run: () => Promise<unknown>) => {
    try {
      await Promise.race([run(), sleep(75_000).then(() => { throw new Error('step timed out') })])
      say('ok', name)
    } catch (err) {
      bad.push(`${locale} ${name}`)
      say('BAD', name, err, await focus())
      await shot(`fail-${name.replace(/\W+/g, '-')}`).catch(() => {})
    }
  }
  const ready = async () => {
    page = await attach()
    await page.settle(1500)
  }
  gateway.reset()
  probe.version = '0.3.7'
  probe.fail = false
  await step('offer', async () => {
    await resetApp(tag)
    await adb('shell', 'appops', 'set', APP_ID, 'REQUEST_INSTALL_PACKAGES', 'default')
    await launch()
    await ready()
    await page.eval(`(() => {
      const cap = window.Capacitor
      const native = cap.nativePromise.bind(cap)
      cap.nativePromise = (plugin, method, options) =>
        plugin === 'Companion' && method === 'scanQr'
          ? Promise.resolve({ value: ${JSON.stringify(gateway.qr('10.0.2.2'))} })
          : native(plugin, method, options)
      return true
    })()`)
    await tapElement(page, '.screen--pair .button--primary')
    await page.waitFor(`${count('.current')} && ${SHEET}`)
    await shot('1-offer')
    await sleep(2000)
    expect(apks()).toBe(0)
  })
  await step('not now', async () => {
    await tapElement(page, '.sheet__later')
    await page.waitFor(`!${count('.sheet')}`)
    await tapElement(page, tab(4))
    await page.waitFor(count('.update-row__state--new'))
    await shot('2-settings-update-ready')
  })
  await step('back closes it from Settings', async () => {
    await tapElement(page, '.update-row')
    await page.waitFor(SHEET)
    await back()
    await sleep(1000)
    say(await focus())
    await page.waitFor(`!${count('.sheet')} && ${count('.update-row')}`, 5000)
  })
  await step('newer again, while a summary is open', async () => {
    await tapElement(page, tab(1))
    await page.waitFor(count('.current'))
    await tapElement(page, '.lecture:not(:disabled)')
    await page.waitFor(`!${count('.bottombar')} && ${count('.button--back')}`)
    probe.version = '0.3.8'
    gateway.down = true
    await sleep(4000)
    gateway.down = false
    await page.eval(`(document.dispatchEvent(new Event('visibilitychange')), true)`)
    await sleep(4000)
    expect(await page.eval(count('.sheet'))).toBe(0)
    await tapElement(page, '.button--back')
    await page.waitFor(`${SHEET} && ${count('.bottombar')}`)
    await sleep(1500)
    expect(await page.eval(SHEET)).toBe(1)
    say('history', await page.eval('JSON.stringify([history.length, history.state])'))
    await back()
    await page.waitFor(`!${count('.sheet')} && ${count('.current')}`, 5000)
    say(await focus())
  })
  await step('newer again, summary closed by back', async () => {
    await tapElement(page, tab(1))
    await page.waitFor(count('.current'))
    await tapElement(page, '.lecture:not(:disabled)')
    await page.waitFor(`!${count('.bottombar')} && ${count('.button--back')}`)
    probe.version = '0.3.9'
    gateway.down = true
    await sleep(4000)
    gateway.down = false
    await page.eval(`(document.dispatchEvent(new Event('visibilitychange')), true)`)
    await sleep(4000)
    expect(await page.eval(count('.sheet'))).toBe(0)
    await back()
    await page.waitFor(`${SHEET} && ${count('.bottombar')}`)
    await sleep(1500)
    expect(await page.eval(SHEET)).toBe(1)
    say('history', await page.eval('JSON.stringify([history.length, history.state])'))
    await back()
    await page.waitFor(`!${count('.sheet')} && ${count('.current')}`, 5000)
    say(await focus())
  })
  await step('back on an offer nobody touched', async () => {
    probe.version = '0.3.7'
    page.close()
    await adb('shell', 'am', 'force-stop', APP_ID)
    await launch()
    await ready()
    await page.waitFor(SHEET)
    await sleep(1000)
    await shot('1c-offer-at-launch')
    await back()
    await sleep(1500)
    say(await focus())
    await page.waitFor(`!${count('.sheet')} && ${count('.current')}`, 5000)
    // With nothing open, back still leaves the app.
    await back()
    await focusedWindow(/launcher/i)
  })
  page.close()
  await adb('install', '-r', '-d', 'android/app/build/outputs/apk/debug/app-debug.apk')
  expect(bad).toEqual([])
}, 600_000)
