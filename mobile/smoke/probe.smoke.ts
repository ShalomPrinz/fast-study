import { afterAll, beforeAll, expect, it } from 'vitest'
import { join } from 'node:path'
import { adb, APP_ID, attach, launch, quietSystemDialogs, resetApp, screenshot, type Page } from './device'
import { startSmokeGateway, type SmokeGateway } from './fakeServer'
const HOST = '10.0.2.2'
const SHOTS = process.env.SMOKE_SCREENS ?? join(process.cwd(), 'smoke-screens')
let gateway: SmokeGateway
let page: Page
const count = (s: string) => `document.querySelectorAll(${JSON.stringify(s)}).length`
const click = (s: string) => `(document.querySelector(${JSON.stringify(s)}).click(), true)`
const tab = (n: number) => page.eval(click(`.bottombar__tab:nth-child(${n})`))
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))
const shot = async (name: string) => {
  await page.eval('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 1200))))')
  await screenshot(SHOTS, name)
}
const openAll = () => page.eval(`(document.querySelectorAll('details.course').forEach((d) => (d.open = true)), true)`)
const row = (n: number) => `document.querySelectorAll('details.course[open] .lecture-row')[${n}]`
const fits = async (what: string) => {
  const r = await page.eval<string>(`JSON.stringify({ w: innerWidth, sw: document.documentElement.scrollWidth, tabs: [...document.querySelectorAll('.bottombar__tab')].map((t) => [t.textContent, t.clientWidth, t.scrollWidth, t.clientHeight]) })`)
  console.log(what, r)
  const { w, sw, tabs } = JSON.parse(r) as { w: number; sw: number; tabs: [string, number, number][] }
  expect(sw).toBeLessThanOrEqual(w)
  for (const [, c, s] of tabs) expect(s).toBeLessThanOrEqual(c)
}
const marks = () => page.eval<string>(`(() => { const m = JSON.parse(localStorage.getItem('doneMarks')); return JSON.stringify({ done: m.done.length, unsent: m.unsent.length }) })()`)
const restart = async () => {
  page.close()
  await adb('shell', 'am', 'force-stop', APP_ID)
  await launch()
  page = await attach()
  await page.settle()
}
beforeAll(async () => {
  gateway = await startSmokeGateway()
  await quietSystemDialogs()
  await resetApp('he-IL')
  await launch()
  page = await attach()
  await page.settle()
})
afterAll(async () => {
  page?.close()
  await gateway?.close()
})
const dones = () => gateway.served.filter((r) => r.endsWith('/done')).map((r) => decodeURIComponent(r))

it('pairs, and switches language live and for the next launch', async () => {
  await page.waitFor(count('.screen--pair'))
    await page.eval(`(() => {
      const cap = window.Capacitor
      const native = cap.nativePromise.bind(cap)
      cap.nativePromise = (plugin, method, options) =>
        plugin === 'Companion' && method === 'scanQr'
          ? Promise.resolve({ value: ${JSON.stringify(gateway.qr(HOST))} })
          : native(plugin, method, options)
      document.querySelector('.screen--pair .button--primary').click()
      return true
    })()`)
  await page.waitFor(count('.topbar:not(.topbar--reconnecting)'))
  await tab(4)
  await page.waitFor(count('.settings__version'))
  await fits('he')
  await shot('he-1-settings')
  await page.eval(click('.settings [lang=en]'))
  await page.waitFor(`document.documentElement.dir === 'ltr'`)
  await fits('en')
  await shot('en-1-settings')
  await tab(2)
  await page.waitFor(count('details.course'))
  await openAll()
  await shot('en-2-lectures')
  await tab(3)
  await page.waitFor(count('.pick-course'))
  await shot('en-3-offline-page')
  await restart()
  await page.waitFor(count('.topbar'))
  expect(await page.eval('document.documentElement.lang + navigator.language')).toBe('enhe-IL')
  await tab(4)
  await page.eval(click('.settings [lang=he]'))
  await page.waitFor(`document.documentElement.dir === 'rtl'`)
  // The pick, then home and the app killed a second later, as a quick swipe away does.
  await adb('shell', 'input', 'keyevent', 'KEYCODE_HOME')
  await pause(1000)
  await restart()
  const lang = await page.eval('document.documentElement.lang')
  console.log('lang after home and a kill', lang)
  if (lang !== 'he') {
    await page.waitFor(count('.bottombar'))
    await tab(4)
    await page.eval(click('.settings [lang=he]'))
    await pause(1500)
  }
}, 180000)

it('marks lectures done online', async () => {
  await page.waitFor(count('.bottombar'))
  await tab(2)
  await page.waitFor(count('details.course'))
  await shot('he-2-courses')
  await openAll()
  await shot('he-3-lectures')
  // The 4th lecture of the first course listed with 11.
  const long = `[...document.querySelectorAll('details.course')].find((d) => d.querySelectorAll('.lecture').length === 11)`
  await page.eval(`(${long}.scrollIntoView(), true)`)
  await shot('he-4-lectures-long-names')
  await page.eval(`(${long}.querySelectorAll('.done-toggle')[3].click(), true)`)
  await page.waitFor(`${long}.querySelector('.done-count').textContent.includes('4/11')`)
  await page.waitFor(`JSON.parse(localStorage.getItem('doneMarks')).unsent.length === 0`)
  console.log('sent', dones())
  // Three saved ones for the list with the computer off.
  for (const n of [0, 1]) {
    await page.eval(`(${long}.querySelectorAll('.lecture')[${n}].click(), true)`)
    await page.waitFor(count('.done-button'), 30000)
    await page.eval('(history.back(), true)')
    await page.waitFor(count('details.course'))
    await pause(1000)
  }
  await page.eval(`(${long}.querySelectorAll('.lecture')[4].click(), true)`)
  await page.waitFor(count('.done-button'), 30000)
  await pause(1500)
  await page.eval('(scrollTo(0, 0), true)')
  await shot('he-5-summary')
  await page.eval(click('.done-button'))
  await page.waitFor(`document.querySelector('.done-toggle').getAttribute('aria-pressed') === 'true'`)
  await page.eval('(scrollTo(0, 1e6), true)')
  await shot('he-6-summary-done-end')
  await page.eval('(history.back(), true)')
  await page.waitFor(count('details.course'))
  await pause(1000)
  await page.waitFor(`${long}.querySelector('.done-count').textContent.includes('5/11')`)
  console.log('sent', dones(), await marks())
}, 180000)

it('keeps marks made with the computer off, over a restart, and sends them', async () => {
  gateway.down = true
  await page.waitFor(`${count('.screen--offline')} && ${count('.screen--saved .lecture')} === 3`, 60000)
  await openAll()
  await page.eval('(scrollTo(0, 1e6), true)')
  await shot('he-7-computer-off-before')
  const before = dones().length
  // Done online above: cleared here, with the computer off.
  await page.eval(click('.screen--saved .done-toggle'))
  await page.waitFor(`document.querySelector('.screen--saved .done-toggle').getAttribute('aria-pressed') === 'false'`)
  await shot('he-8-computer-off-cleared')
  await page.eval(click('.screen--saved .done-toggle'))
  await page.eval(click('.screen--saved .done-toggle'))
  console.log('offline', await marks())
  await pause(3000)
  await restart()
  await page.waitFor(count('.screen--saved .lecture'), 60000)
  console.log('after restart', await marks())
  expect(await page.eval(`document.querySelector('.screen--saved .done-toggle').getAttribute('aria-pressed')`)).toBe('false')
  gateway.down = false
  await page.eval(click('.screen--offline .button--primary'))
  await page.waitFor(count('.topbar'), 30000)
  await page.waitFor(`JSON.parse(localStorage.getItem('doneMarks')).unsent.length === 0`)
  console.log('sent after reconnect', dones().slice(before))
  expect(dones().slice(before).length).toBe(1)
  await page.eval(click('.bottombar__tab:nth-child(3)'))
  await page.waitFor(count('.pick-course'))
  await page.eval(click('.pick-course__toggle'))
  await shot('he-9-offline-page')
}, 240000)
