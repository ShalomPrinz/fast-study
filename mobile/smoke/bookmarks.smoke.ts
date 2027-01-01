import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { adb, attach, launch, quietSystemDialogs, resetApp, screenshot, wifi, type Page } from './device'
import { startSmokeGateway, type SmokeGateway } from './fakeServer'

// Throwaway probe: bookmarks on the emulator, with real long presses.
const SHOTS = process.env.SMOKE_SCREENS ?? 'smoke-screens'
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
let gateway: SmokeGateway
let page: Page
const count = (s: string) => `document.querySelectorAll(${JSON.stringify(s)}).length`
const log = (...a: unknown[]) => console.log('##BM', ...a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))))

async function origin(): Promise<[number, number]> {
  const xml = await adb('exec-out', 'uiautomator', 'dump', '/dev/tty')
  const view = /class="android\.webkit\.WebView"[^>]*bounds="\[(\d+),(\d+)\]/.exec(xml)
  return view ? [Number(view[1]), Number(view[2])] : [0, 0]
}
// A finger resting on a CSS point for `ms`, or dragged by `dy` CSS px over `ms`.
async function press(x: number, y: number, ms: number, dy = 0) {
  const [left, top] = await origin()
  const dpr = await page.eval<number>('devicePixelRatio')
  const sx = Math.round(left + x * dpr)
  const sy = Math.round(top + y * dpr)
  await adb('shell', 'input', 'swipe', `${sx}`, `${sy}`, `${sx}`, `${Math.round(sy + dy * dpr)}`, `${ms}`)
}
async function pressOn(selector: string, ms = 900) {
  const [x, y] = await page.eval<[number, number]>(`(() => {
    const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect()
    return [r.x + r.width / 2, r.y + r.height / 2]
  })()`)
  await press(x, y, ms)
}
const stored = () => page.eval<{ page: number; y: number; note: string; name: string }[]>(`JSON.parse(localStorage.getItem('bookmarks') ?? '[]')`)
const clickText = (selector: string, text: string) =>
  page.eval(`(() => {
    const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.textContent.includes(${JSON.stringify(text)}))
    el.click()
    return true
  })()`)
const typeNote = (text: string) =>
  page.eval(`(() => {
    const input = document.querySelector('.bookmark-note input')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(text)})
    return input.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)
// Where the bookmark's spot is on screen against where it should be, a third down.
const where = (b: { page: number; y: number }) =>
  page.eval<Record<string, number>>(`(() => {
    const p = document.querySelectorAll('.pdf__page')[${b.page - 1}].getBoundingClientRect()
    const spot = p.top + p.height * ${b.y}
    const m = document.querySelector('.pdf__mark')?.getBoundingClientRect()
    return { V: innerWidth, H: innerHeight, spot, wanted: innerHeight / 3, off: spot - innerHeight / 3, mark: m ? m.top + m.height / 2 : -1, scrollY }
  })()`)
async function rotate(r: 0 | 1) {
  await adb('shell', 'settings', 'put', 'system', 'accelerometer_rotation', '0')
  await adb('shell', 'settings', 'put', 'system', 'user_rotation', String(r))
  await sleep(3000)
}
const pdfShown = () => page.waitFor(count('.pdf__page canvas'), 30_000).then(() => sleep(1500))
const back = () => page.eval('(history.back(), true)').then(() => sleep(800))

beforeAll(async () => {
  gateway = await startSmokeGateway()
  await quietSystemDialogs()
  await wifi(true)
})
afterAll(async () => {
  await gateway?.close()
})

const COURSE = `[...document.querySelectorAll('.current')].find((c) => c.querySelector('.course__title').textContent.startsWith('אלגוריתמים'))`
const openCards = (open: boolean, which = '.current') =>
  page.eval(`(document.querySelectorAll('.screen:not([hidden]) ${which}').forEach((d) => (d.open = ${open})), true)`)

const swipe = async (x1: number, x2: number, y: number, dy = 0) => {
  const [left, top] = await origin()
  const dpr = await page.eval<number>('devicePixelRatio')
  const P = (v: number) => `${Math.round(v * dpr)}`
  await adb('shell', 'input', 'swipe', `${Math.round(left + x1 * dpr)}`, `${Math.round(top + y * dpr)}`, `${Math.round(left + x2 * dpr)}`, `${Math.round(top + (y + dy) * dpr)}`, '400')
  void P
}
const LATEST = '.screen:not([hidden]) .bookmarks--latest'
const rowState = () =>
  page.eval(`(() => { const r = document.querySelector(${JSON.stringify(LATEST)}); const b = [...r.querySelectorAll('.bookmark')].map((e) => Math.round(e.getBoundingClientRect().height)); return { scrollLeft: r.scrollLeft, scrollWidth: r.scrollWidth, width: r.clientWidth, heights: b, sheets: document.querySelectorAll('.sheet[open]').length, summary: document.querySelectorAll('.pdf').length, scrollY } })()`)

describe.sequential.each([
  {
    locale: 'he',
    tag: 'he-IL',
    notes: ['לחזור להוכחה של משפט המאסטר במקרה השלישי ולבדוק את חסם הזמן', 'תרגיל 4 עם רקורסיה על עץ בינארי מאוזן, לפתור שוב לפני המבחן'],
    short: ['הוכחה', 'תרגיל 4'],
  },
  {
    locale: 'en',
    tag: 'en-US',
    notes: ['Back to the master theorem proof, the third case, and check the time bound', 'Exercise 4 with recursion on a balanced binary tree, solve again before the exam'],
    short: ['Proof', 'Exercise 4'],
  },
])('$locale', ({ locale, tag, notes, short }) => {
  const shot = (name: string) => screenshot(SHOTS, `${locale}-${name}`)
  beforeAll(async () => {
    gateway.reset()
    await rotate(0)
    await resetApp(tag)
    await launch()
    page = await attach()
    await page.settle()
    await page.waitFor(count('.screen--pair'))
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
    await page.waitFor(count('.lecture:not(:disabled)'))
  })
  afterAll(async () => {
    page?.close()
  })

  it('sets two bookmarks with long notes', async () => {
    await page.eval(`(() => { const card = ${COURSE}; card.open = true; card.querySelector('.current__all').click(); return true })()`)
    await page.waitFor(count('.screen--course'))
    for (const [i, name] of ['הרצאה 3', 'תרגול 2'].entries()) {
      await clickText('.screen--course .lecture', name)
      await pdfShown()
      await page.eval('(scrollTo(0, 900), true)')
      await sleep(800)
      await press(150, await page.eval<number>('Math.round(innerHeight * 0.55)'), 900)
      await page.waitFor(count('.sheet[open]'))
      await typeNote(notes[i])
      await page.eval(`(document.querySelector('.sheet button[type=submit]').click(), true)`)
      await page.waitFor(`!${count('.sheet[open]')}`)
      await back()
    }
    await page.eval('(scrollTo(0, 0), true)')
    await sleep(600)
    await shot('1-course-page')
  })

  it('shows Home with long ones, at rest and swiped, and keeps the page scrolling up and down', async () => {
    await back()
    await page.eval('(scrollTo(0, 0), true)')
    await openCards(false)
    await page.eval(`(${COURSE}.open = true, true)`)
    await sleep(600)
    await shot('2-home-course-open')
    await openCards(false)
    await sleep(600)
    log(locale, 'at rest', await rowState())
    await shot('3-home-long-at-rest')
    const y = await page.eval<number>(`(() => { const r = document.querySelector(${JSON.stringify(LATEST)}).getBoundingClientRect(); return r.top + r.height / 2 })()`)
    const W = await page.eval<number>('innerWidth')
    if (locale === 'he') await swipe(W * 0.2, W * 0.85, y)
    else await swipe(W * 0.85, W * 0.15, y)
    await sleep(1200)
    log(locale, 'after a sideways swipe', await rowState())
    await shot('4-home-long-swiped')
    await openCards(true)
    await page.eval('(scrollTo(0, 0), true)')
    await sleep(600)
    await swipe(W * 0.5, W * 0.5, y, -350)
    await sleep(1200)
    log(locale, 'after an upward swipe begun on the row', await rowState())
    await openCards(false)
    await page.eval('(scrollTo(0, 0), true)')
    await sleep(600)
  })

  it('shows Home with short ones', async () => {
    for (const [i, note] of short.entries()) {
      await page.eval(`(document.querySelector(${JSON.stringify(LATEST)}).scrollLeft = 0, document.querySelector(${JSON.stringify(LATEST)} + ' li:nth-child(${i + 1})').scrollIntoView({ inline: 'nearest', block: 'nearest' }), true)`)
      await sleep(600)
      await pressOn(`${LATEST} li:nth-child(${i + 1}) .bookmark`)
      await page.waitFor(count('.sheet[open]'))
      await typeNote(note)
      await page.eval(`(document.querySelector('.sheet button[type=submit]').click(), true)`)
      await page.waitFor(`!${count('.sheet[open]')}`)
      await sleep(400)
    }
    await page.eval('(scrollTo(0, 0), true)')
    await sleep(600)
    log(locale, 'short', await rowState())
    await shot('5-home-short')
  })

  it('shows the saved list open', async () => {
    gateway.down = true
    await page.waitFor(`${count('.screen--offline')} && ${count('.screen--saved .lecture')}`, 60_000)
    await page.eval(`(document.querySelectorAll('.screen--saved details').forEach((d) => (d.open = true)), document.querySelector('.screen--saved').scrollIntoView(), true)`)
    await sleep(800)
    await shot('6-saved-open')
    gateway.down = false
  })
})
