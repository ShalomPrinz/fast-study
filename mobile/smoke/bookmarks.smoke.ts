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

describe.sequential.each([
  { locale: 'he', tag: 'he-IL', note: 'לחזור להוכחה' },
  { locale: 'en', tag: 'en-US', note: 'Back to the proof' },
])('$locale', ({ locale, tag, note }) => {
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
    await rotate(0)
  })

  it('sets a bookmark by a long press, with a note', async () => {
    await page.eval(`(() => {
      const card = [...document.querySelectorAll('.current')].find((c) => c.querySelector('.course__title').textContent === 'אלגוריתמים')
      card.open = true
      card.querySelector('.current__all').click()
      return true
    })()`)
    await page.waitFor(count('.screen--course'))
    await clickText('.screen--course .lecture', 'הרצאה 3')
    await pdfShown()
    await page.eval('(scrollTo(0, 900), true)')
    await sleep(800)
    // A slow drag is a scroll, never a bookmark.
    await press(200, 500, 1200, -250)
    await sleep(800)
    log(locale, 'after a slow drag: bookmarks', (await stored()).length, 'sheet', await page.eval(count('.sheet[open]')))
    const y = await page.eval<number>('Math.round(innerHeight * 0.55)')
    const expected = await page.eval(`(() => {
      const p = [...document.querySelectorAll('.pdf__page')].map((e, i) => [i + 1, e.getBoundingClientRect()]).find(([, r]) => ${y} >= r.top && ${y} <= r.bottom)
      return p && { page: p[0], y: (${y} - p[1].top) / p[1].height }
    })()`)
    await press(150, y, 900)
    await page.waitFor(count('.sheet[open]'))
    await sleep(500)
    log(locale, 'long press: stored', await stored(), 'expected', expected)
    await shot('1-long-press-sheet')
    await typeNote(note)
    await sleep(300)
    await shot('2-note-typed')
    await page.eval(`(document.querySelector('.sheet button[type=submit]').click(), true)`)
    await page.waitFor(`!${count('.sheet[open]')}`)
    await sleep(500)
    log(locale, 'after save', await stored(), 'markers', await page.eval(count('.pdf__mark')), 'scrollY', await page.eval('scrollY'))
    await shot('3-marker-on-page')
    expect((await stored())[0].note).toBe(note)
  })

  it('sets one on a recitation, without a note, and lists both on the course page', async () => {
    await back()
    await clickText('.screen--course .lecture', 'תרגול 2')
    await pdfShown()
    const y = await page.eval<number>('Math.round(innerHeight * 0.4)')
    await press(200, y, 900)
    await page.waitFor(count('.sheet[open]'))
    await page.eval(`(document.querySelector('.sheet button[type=submit]').click(), true)`)
    await page.waitFor(`!${count('.sheet[open]')}`)
    await back()
    await page.eval('(scrollTo(0, 0), true)')
    await sleep(600)
    log(locale, 'course page rows', await page.eval(count('.screen--course .bookmarks')), 'chips', await page.eval(count('.screen--course .bookmark')))
    await shot('4-course-page')
    await back()
    await page.eval('(scrollTo(0, 0), true)')
    await sleep(600)
    log(locale, 'home rows', await page.eval(count('.screen:not([hidden]) .current .bookmarks')))
    await shot('5-home')
  })

  it('opens the PDF at the spot, in landscape and in portrait', async () => {
    const [b] = await stored()
    await rotate(1)
    await page.eval(`(() => {
      const card = [...document.querySelectorAll('.current')].find((c) => c.querySelector('.course__title').textContent === 'אלגוריתמים')
      card.open = true
      return true
    })()`)
    await sleep(500)
    await shot('6-home-landscape')
    await clickText('.screen:not([hidden]) .current .bookmark', note)
    await pdfShown()
    log(locale, 'opened in landscape', await where(b))
    await shot('7-opened-landscape')
    await back()
    await rotate(0)
    await clickText('.screen:not([hidden]) .current .bookmark', note)
    await pdfShown()
    log(locale, 'opened in portrait', await where(b))
    await shot('8-opened-portrait')
    await back()
  })

  it('opens its note and removal on a long press of its row entry', async () => {
    await pressOn('.screen:not([hidden]) .current .bookmark')
    await page.waitFor(count('.sheet[open]'))
    await sleep(500)
    await shot('9-row-long-press')
    await page.eval(`(document.querySelector('.sheet button[type=submit]').click(), true)`)
    await page.waitFor(`!${count('.sheet[open]')}`)
  })

  it('lists and opens them offline, and removes one from its marker', async () => {
    gateway.down = true
    await page.waitFor(`${count('.screen--offline')} && ${count('.screen--saved .lecture')}`, 60_000)
    await page.eval(`(document.querySelectorAll('.screen--saved details').forEach((d) => (d.open = true)), true)`)
    await sleep(800)
    log(locale, 'offline chips', await page.eval(count('.screen--saved .bookmark')))
    await shot('10-offline')
    const [b] = await stored()
    await clickText('.screen--saved .bookmark', note)
    await pdfShown()
    log(locale, 'opened offline', await where(b))
    await page.eval(`(document.querySelector('.pdf__mark').click(), true)`)
    await page.waitFor(count('.sheet[open]'))
    await page.eval(`(document.querySelector('.bookmark-remove').click(), true)`)
    await page.waitFor(`!${count('.sheet[open]')}`)
    log(locale, 'after remove', (await stored()).length, 'markers', await page.eval(count('.pdf__mark')))
    await back()
    gateway.down = false
  })
})
