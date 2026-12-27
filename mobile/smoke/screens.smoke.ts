// Each screen of the installed debug APK opens and shows its content, in Hebrew and in English,
// against the fake gateway; a screenshot of each lands in SMOKE_SCREENS. Flows stay in unit tests.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { join } from 'node:path'
import {
  adb,
  allowKeyboard,
  APP_ID,
  attach,
  focusedWindow,
  keyboard,
  launch,
  quietSystemDialogs,
  recentLogcat,
  resetApp,
  screenshot,
  shareFile,
  shareText,
  tapElement,
  tapText,
  wifi,
  type Page,
} from './device'
import { startSmokeGateway, type SmokeGateway } from './fakeServer'

// The emulator's alias for the host, where the fake listens.
const HOST = '10.0.2.2'
// Documentation addresses no network has: a connect there goes unanswered, as to a computer's virtual adapter.
const SILENT = ['192.0.2.1', '198.51.100.1']
const SHOTS = process.env.SMOKE_SCREENS ?? join(process.cwd(), 'smoke-screens')

let gateway: SmokeGateway
beforeAll(async () => {
  gateway = await startSmokeGateway()
  await quietSystemDialogs()
  await allowKeyboard()
  await wifi(true)
})
afterAll(async () => {
  await gateway?.close()
})

// The newer JavaScript pdf.js's modern build calls, as the WebView has them.
const PDFJS_NEEDS = `JSON.stringify({
  promiseTry: typeof Promise.try,
  sumPrecise: typeof Math.sumPrecise,
  fromBase64: typeof Uint8Array.fromBase64,
  toHex: typeof Uint8Array.prototype.toHex,
  getOrInsertComputed: typeof Map.prototype.getOrInsertComputed,
})`
const count = (selector: string) => `document.querySelectorAll(${JSON.stringify(selector)}).length`
const click = (selector: string) =>
  `(document.querySelector(${JSON.stringify(selector)}).click(), true)`

// The bottom bar's tabs, in its order.
const tab = (name: 'home' | 'status' | 'offline' | 'settings') =>
  click(`.bottombar__tab:nth-child(${['home', 'status', 'offline', 'settings'].indexOf(name) + 1})`)

describe.sequential.each([
  { locale: 'he', tag: 'he-IL' },
  { locale: 'en', tag: 'en-US' },
])('$locale', ({ locale, tag }) => {
  let page: Page
  // The screen lags the DOM by a frame or more, so a shot waits for two paints and a moment more.
  const shot = async (name: string) => {
    await page
      ?.eval(
        'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 500))))',
      )
      .catch(() => {})
    await screenshot(SHOTS, `${locale}-${name}`)
  }

  beforeAll(async () => {
    gateway.reset()
    await resetApp(tag)
    await launch()
    page = await attach()
    await page.settle()
  })
  afterAll(() => page?.close())

  // A failure reports what the page showed, its console and the device log, beside a screenshot.
  beforeEach(({ task, onTestFailed }) => {
    onTestFailed(async () => {
      const name = task.name.replace(/\W+/g, '-')
      await shot(`fail-${name}`).catch(() => {})
      const seen = await page
        ?.eval<string>(
          `JSON.stringify({ url: location.href, lang: document.documentElement.lang, language: navigator.language, text: document.body?.innerText.slice(0, 600) })`,
        )
        .catch((err: unknown) => `page unreadable: ${String(err)}`)
      const logcat = await recentLogcat().catch((err: unknown) => String(err))
      console.log(
        `--- ${locale} / ${task.name}\npage: ${seen}\nserved: ${gateway.served.slice(-12).join(', ')}\nconsole:\n${page?.log.slice(-40).join('\n')}\nlogcat:\n${logcat.split('\n').slice(-80).join('\n')}`,
      )
    })
  })

  it('opens on the Pair screen in the app language', async () => {
    await page.waitFor(count('.screen--pair'))
    console.log(
      `${locale}: app locales ${await adb('shell', 'cmd', 'locale', 'get-app-locales', APP_ID)}, ` +
        `navigator ${await page.eval('navigator.language')}, ${await page.eval('navigator.userAgent')}, ` +
        `pdf.js needs: ${await page.eval(PDFJS_NEEDS)}`,
    )
    expect(await page.eval('document.documentElement.lang')).toBe(locale)
    expect(await page.eval('document.documentElement.dir')).toBe(locale === 'he' ? 'rtl' : 'ltr')
    await shot('1-pair')
  })

  it('pairs with a scanned code and shows Home', async () => {
    // The camera is out of reach, so the scanner's answer is the pairing QR's text; one evaluation, so
    // the stand-in and the tap land in the same page.
    await page.eval(`(() => {
      const cap = window.Capacitor
      const native = cap.nativePromise.bind(cap)
      cap.nativePromise = (plugin, method, options) =>
        plugin === 'Companion' && method === 'scanQr'
          ? Promise.resolve({ value: ${JSON.stringify(gateway.qr(HOST, ...SILENT))} })
          : native(plugin, method, options)
      document.querySelector('.screen--pair .button--primary').click()
      return true
    })()`)
    // Three courses' next lectures and one's next recitation, one with no summary yet, and the fourth
    // course's two lines, all done.
    await page.waitFor(`${count('.current .lecture:not(.current__all)')} === 4`)
    expect(gateway.served).toContain('POST /pair')
    expect(await page.eval(count('.current .lecture:disabled'))).toBe(1)
    expect(await page.eval(count('.current__done'))).toBe(2)
    // Nothing was opened yet, so the first course is the open one.
    expect(await page.eval(count('.current[open]'))).toBe(1)
    expect(await page.eval(count('.current:nth-child(1)[open]'))).toBe(1)
    await shot('2-home')
    await page.eval(click('.current:nth-child(2) summary'))
    await page.waitFor(`${count('.current[open]')} === 2`)
    await shot('2a-home-expanded')
  })

  it('opens a course’s page with all its lectures, and gives Home back as it was', async () => {
    await page.eval(click('.current:nth-child(2) .current__all'))
    await page.waitFor(count('.screen--course'))
    const rows = '.screen--course .lecture-row'
    expect(await page.eval(count(rows))).toBe(7)
    expect(await page.eval(count(`${rows}--done`))).toBe(3)
    expect(await page.eval(count('.bottombar'))).toBe(0)
    await shot('3a-course')
    // Its third lecture is not done: a tap and another send the native transport's PUT and DELETE.
    const third = '.screen--course li:nth-child(3) .done-toggle'
    await page.eval(click(third))
    await page.waitFor(`${count(`${rows}--done`)} === 4`)
    await page.eval(click(third))
    await page.waitFor(`JSON.parse(localStorage.getItem('doneMarks')).unsent.length === 0`)
    expect(gateway.served.filter((r) => r.endsWith('/done')).map((r) => r.split(' ')[0])).toEqual([
      'PUT',
      'DELETE',
    ])
    await page.eval('(history.back(), true)')
    await page.waitFor(`${count('.bottombar')} && !${count('.screen--course')}`)
    expect(await page.eval(count('.screen:not([hidden]) .current[open]'))).toBe(2)
  })

  it('searches the summaries from Home, and gives the search back after a summary', async () => {
    const type = (text: string) =>
      page.eval(`(() => {
        const input = document.querySelector('.search__input')
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(text)})
        return input.dispatchEvent(new Event('input', { bubbles: true }))
      })()`)
    // Five lectures of three courses, all read.
    const found = `${count('.lecture--found')} === 5 && ${count('.search-status > *')} === 0`
    try {
      await tapElement(page, '.search__input')
      await keyboard(true)
      await type('מיון')
      await page.waitFor(found)
      expect(await page.eval(count('.found'))).toBe(3)
      // The keyboard still slides in once Android calls it open.
      await new Promise((resolve) => setTimeout(resolve, 1_500))
      await shot('2d-search-keyboard')
      // The keyboard's search key.
      await adb('shell', 'input', 'keyevent', 'KEYCODE_ENTER')
      await keyboard(false)
      await shot('2e-search-results')
      // The lecture that later steps open too, so one summary is saved on the phone in the end.
      await page.eval(click('.lecture--found:not(:disabled)'))
      await summaryShown()
      await page.eval('(history.back(), true)')
      await page.waitFor(`${count('.bottombar')} && ${found}`)
      expect(await page.eval(`document.querySelector('.search__input').value`)).toBe('מיון')
      await type('קוונטים')
      await page.waitFor(`${count('.search-status .screen__lead')} && !${count('.found')}`)
      await shot('2f-search-nothing')
    } finally {
      await page.eval(
        `(document.querySelector('.search__clear')?.click(), document.activeElement?.blur(), true)`,
      )
      // Home's cards again, as they were left.
      await page.waitFor(
        `${count('.screen:not([hidden]) > .screen:not([hidden]) .current[open]')} === 2`,
      )
    }
  })

  it('shows the run and the downloads on Status', async () => {
    await page.eval(tab('status'))
    // The run's in-flight lecture and the desktop's running download, with the run's progress.
    await page.waitFor(`${count('.job')} >= 2 && ${count('.progress [role=progressbar]')} === 1`)
    await shot('2c-status')
  })

  it('offers lectures to download on the Offline tab', async () => {
    await page.eval(tab('offline'))
    try {
      await page.waitFor(`${count('.pick-course')} === 4`)
      await page.eval(click('.pick-course__toggle'))
      await page.waitFor(count('.pick-row input:not(:disabled)'))
      await page.eval(click('.pick-row input:not(:disabled)'))
      await page.waitFor(`${count('.pick-row input:checked')} === 1 && ${count('.pick-download')}`)
      await shot('3c-offline-download')
    } finally {
      // Nothing is downloaded: the later screens count the saved lectures and start on Home.
      await page.eval(`(document.querySelector('.pick-row input:checked')?.click(), true)`)
      await page.waitFor(`${count('.pick-download')} === 0`)
      await page.eval(tab('home'))
      await page.waitFor(count('.current'))
    }
  })

  it('shows Settings with its language, the connection and the app version', async () => {
    await page.eval(tab('settings'))
    try {
      // The version comes from the native side.
      await page.waitFor(count('.settings__version'))
      await page.waitFor(count('.connection__state:not(.connection__state--reconnecting)'))
      expect(await page.eval(`document.querySelector('[aria-pressed=true]').lang`)).toBe(locale)
      await shot('3d-settings')
      await page.eval(click('.connection__unpair'))
      await page.waitFor(count('.connection__confirm'))
      await shot('3e-settings-unpair')
      // The dev build is always up to date; the sheet's dialog and its history entry are the WebView's.
      await page.eval(click('.update-row'))
      await page.waitFor(count('dialog.sheet[open]'))
      await shot('3f-settings-update')
      await page.eval('(history.back(), true)')
      await page.waitFor(`${count('.sheet')} === 0 && ${count('.update-row')} === 1`)
    } finally {
      await page.eval(tab('home'))
      await page.waitFor(count('.current'))
    }
  })

  // A summary shows drawn, or as the can't-show notice where the WebView is too old for pdf.js.
  const summaryShown = async () => {
    // Phones keep the WebView current through Play; an emulator image's is fixed and can be too old.
    const missing = Object.entries(JSON.parse(await page.eval<string>(PDFJS_NEEDS)))
      .filter(([, type]) => type !== 'function')
      .map(([name]) => name)
    if (missing.length > 0) {
      await page.waitFor(
        `${count('.summary-unreadable')} && ${count('.summary-open:not(:disabled)')}`,
        30_000,
      )
    } else {
      await page.waitFor(count('.pdf__page canvas'), 30_000)
    }
  }

  it('opens a summary as its PDF, or offers another app where pdf.js cannot draw it', async () => {
    await page.eval(click('.lecture:not(:disabled)'))
    try {
      await summaryShown()
      await shot('4-summary')
    } finally {
      // Back to the tab screens whatever happened, so the next screens start where they expect.
      await page.eval('(history.back(), true)')
      await page.waitFor(count('.bottombar'))
    }
  })

  it('offers Study with AI, whose share opens the share sheet', async () => {
    // Home reloads once a summary closes.
    await page.waitFor(count('.lecture:not(:disabled)'))
    await page.eval(click('.lecture:not(:disabled)'))
    await page.waitFor(count('.summary-open'), 30_000)
    await page.eval(click('.study-open'))
    await page.waitFor(`${count('.screen--study')} && ${count('.study__sites .button')} === 3`)
    await shot('4b-study')
    await page.eval(click('.screen--study .button--primary'))
    // Android's sheet, over the app; its window name differs between Android versions.
    await focusedWindow(/chooser|resolver/i)
    // Not `shot`, which waits on paints of the page the sheet covers; the pause lets the sheet slide in.
    await new Promise((resolve) => setTimeout(resolve, 2_000))
    await screenshot(SHOTS, `${locale}-4c-share-sheet`)
    expect(await page.eval(count('.notice--danger'))).toBe(0)
    // Android reports the pick, and the page keeps it.
    await tapText('Messages')
    await focusedWindow(/messaging/)
    await page.waitFor(`localStorage.getItem('studyChoice')?.includes('messaging')`)
    await launch()
    await focusedWindow(new RegExp(APP_ID))
    // Back leaves Study with AI for the summary, whose one-tap button goes straight to that app.
    await page.eval('(history.back(), true)')
    await page.waitFor(count('.study-again:not(:disabled)'), 30_000)
    await shot('4d-one-tap-other-app')
    await page.eval(click('.study-again'))
    await focusedWindow(/messaging/)
    await launch()
    await focusedWindow(new RegExp(APP_ID))
    await page.eval('(history.back(), true)')
    await page.waitFor(count('.bottombar'))
  })

  it('names the last study choice on its one-tap button, and forgets an app that is gone', async () => {
    const remember = async (choice: object) => {
      await page.eval(
        `(localStorage.setItem('studyChoice', ${JSON.stringify(JSON.stringify(choice))}), true)`,
      )
      await page.waitFor(count('.lecture:not(:disabled)'))
      await page.eval(click('.lecture:not(:disabled)'))
      await page.waitFor(count('.study-again:not(:disabled)'), 30_000)
    }
    await remember({ kind: 'site', name: 'ChatGPT' })
    await shot('4e-one-tap-site')
    await page.eval('(history.back(), true)')
    await page.waitFor(count('.bottombar'))
    await remember({ kind: 'ai_app', app: 'com.anthropic.claude/.Gone', name: 'Claude' })
    await shot('4f-one-tap-ai-app')
    await page.eval(click('.study-again'))
    await page.waitFor(`${count('.screen--study')} && !localStorage.getItem('studyChoice')`)
    await page.eval('(history.back(), true)')
    await page.waitFor(`${count('.study-open')} && !${count('.study-again')}`, 30_000)
    await page.eval('(history.back(), true)')
    await page.waitFor(count('.bottombar'))
  })

  it('opens the download form for a shared link', async () => {
    await shareText('Lecture video https://youtu.be/dQw4w9WgXcQ')
    await page.waitFor(
      `document.querySelector('.share__link')?.textContent === 'https://youtu.be/dQw4w9WgXcQ'`,
    )
    // The course list arrives and one is preselected.
    await page.waitFor(`document.querySelector('select.field__input')?.value`)
    await shot('5-share-link')
    await page.eval(`([...document.querySelectorAll('.screen > .button')].at(-1).click(), true)`)
    await page.waitFor(count('.bottombar'))
  })

  it('lists shared files for review before any upload', async () => {
    await shareFile('/sdcard/Download/lecture-5.mp4', 'video/mp4')
    await page.waitFor(
      `${count('.file')} === 1 && document.querySelector('select.field__input')?.value`,
    )
    await shot('6-share-files')
    await page.eval(`([...document.querySelectorAll('.screen > .button')].at(-1).click(), true)`)
    await page.waitFor(count('.bottombar'))
  })

  it('shows Reconnecting once the heartbeat stops', async () => {
    await page.eval(tab('settings'))
    gateway.beating = false
    await page.waitFor(count('.connection__state--reconnecting'), 60_000)
    await shot('7-reconnecting')
    // Beating again, the reopened stream's first event clears it.
    gateway.beating = true
    await page.waitFor(`${count('.connection__state--reconnecting')} === 0`, 30_000)
  })

  it('shows the offline screen once the desktop drops off', async () => {
    gateway.down = true
    // The summary opened above is the one saved on the phone.
    await page.waitFor(
      `${count('.screen--offline')} && ${count('.screen--saved .lecture')} === 1`,
      30_000,
    )
    await page.eval(`(document.querySelector('.screen--saved details').open = true)`)
    await shot('8-offline')
  })

  it('shows a spinner while connecting, over the saved list on a retry', async () => {
    gateway.holding = true
    gateway.down = false
    try {
      await page.eval(click('.screen--offline .button--primary'))
      await page.waitFor(
        `${count('.connecting__spinner')} && ${count('.screen--saved .lecture')} === 1`,
      )
      await shot('8a-connecting-retry')
      // A reload starts the app over, still paired.
      await page.eval('(location.reload(), true)')
      await page.waitFor(count('.connecting--first'))
      await shot('8a-connecting')
    } finally {
      gateway.down = true
      gateway.holding = false
    }
    await page.waitFor(`${count('.screen--offline')} && ${count('.screen--saved .lecture')} === 1`)
  })

  it('gives up on silent addresses together, not one after another', async () => {
    const ms = await page.eval<number>(`(async () => {
      const from = performance.now()
      document.querySelector('.screen--offline .button--primary').click()
      do await new Promise((r) => setTimeout(r, 50))
      while (!document.querySelector('.screen--offline'))
      return Math.round(performance.now() - from)
    })()`)
    console.log(
      `${locale}: offline ${ms} ms after Try again, with ${SILENT.length} silent addresses`,
    )
    // Two connect timeouts (CompanionPlugin's CONNECT_TIMEOUT_MS) in a row would take 7 s.
    expect(ms).toBeLessThan(6500)
  })

  it('lists the saved summary on the Clean screen, with no desktop', async () => {
    await page.eval(click('.clean-open'))
    await page.waitFor(count('.pick--clean .pick-course'))
    await page.eval(click('.pick-course__toggle'))
    expect(await page.eval(count('.pick-row'))).toBe(1)
    await shot('8b-clean')
    await page.eval('(history.back(), true)')
    await page.waitFor(count('.screen--saved .lecture'))
  })

  it('opens a saved summary while offline', async () => {
    await page.eval(click('.screen--saved .lecture'))
    await summaryShown()
    await shot('9-offline-summary')
  })

  it('opens the saved lectures at once on mobile data, and connects once Wi-Fi is back', async () => {
    const saved = `${count('.no-wifi')} && ${count('.screen--saved .lecture')} === 1`
    await page.eval('(history.back(), true)')
    gateway.down = false
    await page.waitFor(count('.screen--offline'))
    await page.eval(click('.screen--offline .button--primary'))
    await page.waitFor(count('.bottombar'))
    try {
      await wifi(false)
      await page.waitFor(saved)
      // The host answers over the emulator's mobile data too, so a try from a new start would show here.
      const served = gateway.served.length
      await page.eval('(location.reload(), true)')
      // The clock tells the new page from the one still going.
      await page.waitFor(`performance.now() < 15_000 && ${saved}`)
      expect(await page.eval(count('.screen--offline, .connecting'))).toBe(0)
      await page.eval(`(document.querySelector('.screen--saved details').open = true)`)
      await shot('10-no-wifi')
      expect(gateway.served.length).toBe(served)
      const say = async (what: string) =>
        console.log(`PROBE ${locale} ${what}: ` + (await page.eval<string>(`window.Capacitor.nativePromise('Companion','hasLan',{}).then(JSON.stringify)`)))
      const sh = async (cmd: string) => console.log(`PROBE$ ${cmd}\n` + (await adb('shell', cmd).catch((e) => String(e))))
      const nets = `dumpsys connectivity | grep -E 'Active default|NetworkAgentInfo[{]' | cut -c1-400; ip -4 addr`
      const nap = (ms: number) => new Promise((r) => setTimeout(r, ms))
      await sh(nets)
      await say('mobile data only')
      await sh('su 0 cmd wifi start-softap faststudy wpa2 faststudy1 -b 2')
      await nap(3000)
      await sh('su 0 ip addr add 192.168.43.1/24 dev wlan0')
      await nap(8000)
      await sh(nets)
      await say('hotspot on')
      console.log('PROBE before resume', await page.eval(count('.no-wifi')))
      await page.eval(`(document.dispatchEvent(new Event('visibilitychange')), true)`)
      await nap(3000)
      console.log('PROBE hotspot after foreground: online', await page.eval(count('.bottombar')), await page.eval(`document.body.innerText.slice(0,120)`))
      await sh('su 0 ip addr flush dev wlan0; su 0 cmd wifi stop-softap')
      await nap(12000)
      await say('hotspot off')
      console.log('PROBE after hotspot off: no-wifi', await page.eval(count('.no-wifi')))
      await sh('cmd connectivity airplane-mode enable')
      await nap(4000)
      await say('airplane')
      await sh('cmd connectivity airplane-mode disable')
      await nap(8000)
      for (const [k, v] of [['captive_portal_https_url', 'https://192.0.2.1/x'], ['captive_portal_http_url', 'http://192.0.2.1/x'], ['captive_portal_fallback_url', 'http://192.0.2.1/x'], ['captive_portal_other_fallback_urls', 'http://192.0.2.1/x']])
        await adb('shell', 'settings', 'put', 'global', k, v)
      await sh('svc wifi enable')
      await nap(15000)
      await sh(nets)
      await say('Wi-Fi without internet beside mobile data')
      console.log('PROBE screen then', await page.eval(`document.body.innerText.slice(0,200)`))
      for (const k of ['captive_portal_https_url', 'captive_portal_http_url', 'captive_portal_fallback_url', 'captive_portal_other_fallback_urls'])
        await adb('shell', 'settings', 'delete', 'global', k)
      await sh('svc wifi disable')
      await nap(4000)
    } finally {
      await wifi(true)
    }
    await page.waitFor(count('.bottombar'), 30_000)
    await shot('10a-wifi-back')
  }, 300_000)
})
