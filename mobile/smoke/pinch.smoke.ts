import { afterAll, beforeAll, describe, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { adb, attach, launch, quietSystemDialogs, resetApp, screenshot, wifi, type Page } from './device'
import { startSmokeGateway, type SmokeGateway } from './fakeServer'

const SHOTS = process.env.SMOKE_SCREENS ?? 'smoke-screens'
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
let gateway: SmokeGateway
let page: Page
let dev = ''
let W = 0
let H = 0
const count = (s: string) => `document.querySelectorAll(${JSON.stringify(s)}).length`
const click = (s: string) => `(document.querySelector(${JSON.stringify(s)}).click(), true)`

// Real touches: raw evdev frames written to the emulator's touch screen.
const ev = (type: number, code: number, value: number) => {
  const b = Buffer.alloc(24)
  b.writeUInt16LE(type, 16)
  b.writeUInt16LE(code, 18)
  b.writeInt32LE(value, 20)
  return b
}
let rotation = 0
let id = 100
let maxX = 32767
let maxY = 32767
// Screen pixels as shown → the panel's own.
const raw = ([x, y]: number[]) => {
  const [px, py] = rotation === 0 ? [x, y] : [W - 1 - y, x]
  return [Math.round((px / W) * maxX), Math.round((py / H) * maxY)]
}
const frame = (pts: (number[] | null)[], down: boolean) =>
  Buffer.concat([
    ...pts.flatMap((p, slot) => {
      if (!p) return [ev(3, 0x2f, slot), ev(3, 0x39, -1)]
      const [x, y] = raw(p)
      return [
        ev(3, 0x2f, slot),
        ...(down ? [ev(3, 0x39, id++)] : []),
        ev(3, 0x35, x),
        ev(3, 0x36, y),
        ev(3, 0x3a, 0x400),
        ev(3, 0x30, 0x500),
      ]
    }),
    ev(0, 0, 0),
  ])
async function play(frames: Buffer[]) {
  const dir = mkdtempSync(join(tmpdir(), 'pinch-'))
  frames.forEach((f, i) => writeFileSync(join(dir, `f${String(i).padStart(3, '0')}`), f))
  await adb('shell', 'rm', '-rf', '/data/local/tmp/pinch')
  await adb('push', dir, '/data/local/tmp/pinch')
  await adb('shell', `for f in /data/local/tmp/pinch/f*; do cat $f > ${dev}; usleep 12000; done`)
}

const RECORD = `(() => {
  const sheet = document.querySelector('.pdf__sheet')
  window.__rec = { rows: [], on: true, mid: null, m: null, ended: null }
  const R = window.__rec
  const mid = (e) => [(e.touches[0].clientX + e.touches[1].clientX) / 2, (e.touches[0].clientY + e.touches[1].clientY) / 2]
  const start = (e) => {
    if (e.touches.length !== 2) return
    const [x, y] = R.mid = mid(e)
    const pg = [...document.querySelectorAll('.pdf__page')].find((el) => { const r = el.getBoundingClientRect(); return y >= r.top - 40 && y <= r.bottom })
    const r = pg.getBoundingClientRect()
    R.m = { pg, fx: (x - r.left) / r.width, fy: (y - r.top) / r.height }
  }
  const end = (e) => { if (R.ended === null) R.ended = R.rows.length }
  addEventListener('touchstart', start, { capture: true, passive: true })
  addEventListener('touchend', end, { capture: true, passive: true })
  const f = (t) => {
    if (!R.on) { removeEventListener('touchstart', start, true); removeEventListener('touchend', end, true); return }
    const V = document.documentElement.clientWidth
    const r = sheet.getBoundingClientRect()
    const row = { t, w: r.width, L: r.left, R: V - r.right, head: document.querySelector('.summary-head').getBoundingClientRect().left, side: document.documentElement.scrollWidth - V, sx: scrollX }
    if (R.m) { const p = R.m.pg.getBoundingClientRect(); row.dx = p.left + R.m.fx * p.width - R.mid[0]; row.dy = p.top + R.m.fy * p.height - R.mid[1]; row.top = p.top }
    R.rows.push(row)
    requestAnimationFrame(f)
  }
  requestAnimationFrame(f)
  return true
})()`
type Row = { t: number; w: number; L: number; R: number; head: number; side: number; sx: number; dx?: number; dy?: number; top?: number }
async function pinch(name: string, cx: number, cy: number, from: number, to: number, hold?: string, pan = 0) {
  await page.eval(RECORD)
  const at = (d: number) => [
    [cx - d * 0.35, cy - d * 0.35],
    [cx + d * 0.35, cy + d * 0.35],
  ]
  const n = 40
  const moves = Array.from({ length: n }, (_, i) => frame(at(from + ((to - from) * (i + 1)) / n), false))
  const first: Buffer[] = []
  if (pan) {
    const [a] = at(from)
    first.push(frame([[a[0], a[1] + pan]], true))
    for (let i = 1; i <= 12; i++) first.push(frame([[a[0], a[1] + pan * (1 - i / 12)]], false))
    first.push(Buffer.concat([ev(3, 0x2f, 1), frame([at(from)[1]], true).subarray(24)]))
  } else first.push(frame(at(from), true))
  if (hold) {
    await play([...first, ...moves.slice(0, 5)])
    await sleep(700)
    await screenshot(SHOTS, hold)
    await play(moves.slice(5))
  } else await play([...first, ...moves])
  await play([frame([null, null], false)])
  await sleep(1500)
  const { rows, ended, mid, V, dpr } = await page.eval<{ rows: Row[]; ended: number; mid: number[]; V: number; dpr: number }>(
    `(window.__rec.on = false, { rows: window.__rec.rows, ended: window.__rec.ended, mid: window.__rec.mid, V: document.documentElement.clientWidth, dpr: devicePixelRatio })`,
  )
  const f1 = (v?: number) => (v === undefined ? '-' : v.toFixed(2))
  const changed = rows.filter((r, i) => r.dx !== undefined && (i === 0 || r.w !== rows[i - 1].w || i === rows.length - 1))
  const step = Math.max(1, Math.floor(changed.length / 14))
  const line = (r: Row) => `zoom ${(r.w / (changed[0].w || 1)).toFixed(3)} | margins ${f1(r.L)} / ${f1(r.R)} | point off ${f1(r.dx)}, ${f1(r.dy)} | header at ${f1(r.head)} | page side scroll ${r.side}/${r.sx}`
  const after = rows.slice(Math.max(0, (ended ?? rows.length) - 1))
  const range = (k: 'L' | 'top' | 'w') => Math.max(...after.map((r) => r[k] ?? 0)) - Math.min(...after.map((r) => r[k] ?? 0))
  const inPinch = rows.slice(0, ended ?? rows.length).filter((r) => r.dx !== undefined)
  // The most the left margin moved between two frames beyond what the widening explains.
  const jumps = inPinch.slice(1).map((r, i) => Math.abs(r.L - inPinch[i].L) - Math.abs(r.w - inPinch[i].w))
  console.log(
    `\n##PINCH ${name} (view ${V} css px, dpr ${dpr}, fingers at ${mid?.map((v) => v.toFixed(1))}, ${rows.length} frames, ${inPinch.length} in the pinch)\n` +
      changed.filter((_, i) => i % step === 0 || i === changed.length - 1).map(line).join('\n') +
      `\nlast frame before release: ${line(rows[Math.max(0, (ended ?? 1) - 1)])}\nend: ${line(rows[rows.length - 1])}` +
      `\nafter release, over ${after.length} frames, moved: left ${f1(range('L'))} top ${f1(range('top'))} width ${f1(range('w'))}` +
      `\nbiggest left-edge move beyond the widening in one frame: ${f1(Math.max(...jumps))}; largest vertical point error ${f1(Math.max(...inPinch.map((r) => Math.abs(r.dy ?? 0))))}`,
  )
}
async function rotate(r: 0 | 1) {
  rotation = r
  await adb('shell', 'settings', 'put', 'system', 'accelerometer_rotation', '0')
  await adb('shell', 'settings', 'put', 'system', 'user_rotation', String(r))
  await sleep(3000)
}
const state = async (what: string) =>
  console.log(
    `##STATE ${what}: ` +
      (await page.eval<string>(`JSON.stringify((() => {
        const V = document.documentElement.clientWidth
        const box = (s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r && { left: r.left, right: V - r.right, width: r.width } }
        const app = getComputedStyle(document.querySelector('.app'))
        return { V, H: innerHeight, dir: document.documentElement.dir, frame: box('.pdf'), sheet: box('.pdf__sheet'), page: box('.pdf__page'), header: box('.summary-head'), pad: [app.paddingLeft, app.paddingRight], sideScroll: document.documentElement.scrollWidth - V, scrollY, canvases: document.querySelectorAll('.pdf__page canvas').length }
      })())`)),
  )

beforeAll(async () => {
  execFileSync('adb', ['root'])
  await sleep(3000)
  execFileSync('adb', ['wait-for-device'])
  gateway = await startSmokeGateway()
  await quietSystemDialogs()
  await wifi(true)
  await adb('shell', 'cmd', 'overlay', 'enable', 'com.android.internal.display.cutout.emulation.tall').catch((e: unknown) => console.log(String(e)))
  await sleep(3000)
  const list = await adb('shell', 'getevent', '-lp')
  const one = list.split('add device').find((d) => /multi_touch_1"/.test(d)) ?? ''
  dev = /(\/dev\/input\/event\d+)/.exec(one)?.[1] ?? ''
  const max = (axis: string) => Number(new RegExp(`${axis}.*max (\\d+)`).exec(one)?.[1] ?? 32767)
  maxX = max('ABS_MT_POSITION_X')
  maxY = max('ABS_MT_POSITION_Y')
  ;[W, H] = /(\d+)x(\d+)/.exec(await adb('shell', 'wm', 'size'))!.slice(1).map(Number)
  console.log('##DEV', dev, maxX, maxY, W, H, one.slice(0, 1500))
})
afterAll(async () => {
  await gateway?.close()
})

describe.sequential.each([
  { locale: 'he', tag: 'he-IL' },
  { locale: 'en', tag: 'en-US' },
])('$locale', ({ locale, tag }) => {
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
    await page.eval(click('.lecture:not(:disabled)'))
    await page.waitFor(count('.pdf__page canvas'), 30_000)
    await sleep(1500)
  })
  afterAll(async () => {
    page?.close()
    await rotate(0)
  })

  it('pinches in portrait', async () => {
    await state('portrait, unzoomed')
    await page.eval(`(scrollTo(0, 260), true)`)
    await sleep(600)
    await screenshot(SHOTS, `${locale}-1-portrait-before`)
    await pinch(`${locale} portrait, zoom in from rest`, W / 2, H * 0.55, 300, 570, `${locale}-2-portrait-margins-closing`)
    await screenshot(SHOTS, `${locale}-3-portrait-zoomed`)
    await pinch(`${locale} portrait, again from zoomed`, W * 0.3, H * 0.5, 400, 520)
    if (locale === 'he') {
      await pinch(`${locale} portrait, near the edge of a later page, back to rest first`, W / 2, H * 0.5, 900, 250)
      await page.eval(`(scrollTo(0, 1900), true)`)
      await sleep(600)
      await pinch(`${locale} portrait, near the left edge, page 4`, W * 0.22, H * 0.5, 300, 560)
      await pinch(`${locale} portrait, a scroll the first finger began, then a pinch`, W / 2, H * 0.5, 300, 400, undefined, 300)
    }
    await pinch(`${locale} portrait, zoom out to rest`, W / 2, H * 0.5, 900, 220)
    await state('portrait, back at rest')
  })

  it('pinches in landscape, and turns while zoomed', async () => {
    await pinch(`${locale} portrait, zoomed for the turn`, W / 2, H * 0.5, 300, 500)
    await rotate(1)
    await state('turned to landscape while zoomed')
    await screenshot(SHOTS, `${locale}-4-turned-while-zoomed`)
    await pinch(`${locale} landscape, zoom out to rest`, H / 2, W * 0.5, 900, 250)
    await state('landscape, at rest')
    await screenshot(SHOTS, `${locale}-5-landscape-before`)
    await pinch(`${locale} landscape, zoom in from rest`, H / 2, W * 0.5, 400, 640, `${locale}-6-landscape-margins-closing`)
    await state('landscape, zoomed')
    await screenshot(SHOTS, `${locale}-7-landscape-zoomed`)
  })
})
