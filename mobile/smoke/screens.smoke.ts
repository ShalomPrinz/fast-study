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
  screenWidth,
  shareFile,
  shareText,
  tapElement,
  tapText,
  type Page,
} from './device'
import { startSmokeGateway, type SmokeGateway } from './fakeServer'

// The emulator's alias for the host, where the fake listens.
const HOST = '10.0.2.2'
const SHOTS = process.env.SMOKE_SCREENS ?? join(process.cwd(), 'smoke-screens')

let gateway: SmokeGateway
beforeAll(async () => {
  gateway = await startSmokeGateway()
  await quietSystemDialogs()
  await allowKeyboard()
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
const tab = (name: 'home' | 'status' | 'lectures' | 'offline' | 'settings') =>
  click(
    `.bottombar__tab:nth-child(${['home', 'status', 'lectures', 'offline', 'settings'].indexOf(name) + 1})`,
  )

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
          ? Promise.resolve({ value: ${JSON.stringify(gateway.qr(HOST))} })
          : native(plugin, method, options)
      document.querySelector('.screen--pair .button--primary').click()
      return true
    })()`)
    // Three courses' next lectures and one's next recitation, one with no summary yet, and the fourth
    // course's two lines, all done.
    await page.waitFor(`${count('.current .lecture')} === 4`)
    expect(gateway.served).toContain('POST /pair')
    expect(await page.eval(count('.current .lecture:disabled'))).toBe(1)
    expect(await page.eval(count('.current__done'))).toBe(2)
    await shot('2-home')
  })

  it('fits the five tabs on a narrow phone', async () => {
    try {
      await screenWidth(320)
      await page.waitFor('innerWidth <= 321')
      expect(
        await page.eval(
          `[...document.querySelectorAll('.bottombar__tab')].filter((t) => t.scrollWidth > t.clientWidth).map((t) => t.innerText)`,
        ),
      ).toEqual([])
      await shot('2b-home-narrow')
    } finally {
      await screenWidth(null)
      await page.waitFor('innerWidth > 321')
    }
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
      expect(await page.eval(count('.course'))).toBe(3)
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
      await page.waitFor(`${count('.search-status .screen__lead')} && !${count('.course')}`)
      await shot('2f-search-nothing')
    } finally {
      await page.eval(
        `(document.querySelector('.search__clear')?.click(), document.activeElement?.blur(), true)`,
      )
      await page.waitFor(`${count('.current .lecture')} === 4`)
    }
  })

  it('shows the run and the downloads on Status', async () => {
    await page.eval(tab('status'))
    // The run's in-flight lecture and the desktop's running download, with the run's progress.
    await page.waitFor(`${count('.job')} >= 2 && ${count('.progress [role=progressbar]')} === 1`)
    await shot('2c-status')
  })

  it('lists the courses and their lectures', async () => {
    await page.eval(tab('lectures'))
    await page.waitFor(`${count('details.course')} === 4`)
    await shot('3a-courses')
    await page.eval(
      `(document.querySelectorAll('details.course').forEach((d) => (d.open = true)), true)`,
    )
    expect(await page.eval(count('.lecture'))).toBe(14)
    expect(await page.eval(count('.lecture-row--done'))).toBe(7)
    // The course with done marks; without a scroll the emulator pictures the courses still closed.
    await page.eval(`(document.querySelectorAll('details.course')[1].scrollIntoView(), true)`)
    await shot('3b-lectures')
    // The first lecture is not done: a tap and another send the native transport's PUT and DELETE.
    await page.eval(click('.done-toggle'))
    await page.waitFor(`${count('.lecture-row--done')} === 8`)
    await page.eval(click('.done-toggle'))
    await page.waitFor(`JSON.parse(localStorage.getItem('doneMarks')).unsent.length === 0`)
    expect(gateway.served.filter((r) => r.endsWith('/done')).map((r) => r.split(' ')[0])).toEqual([
      'PUT',
      'DELETE',
    ])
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
      // Nothing is downloaded: the later screens count the saved lectures and start on Lectures.
      await page.eval(`(document.querySelector('.pick-row input:checked')?.click(), true)`)
      await page.waitFor(`${count('.pick-download')} === 0`)
      await page.eval(tab('lectures'))
      await page.waitFor(count('details.course'))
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
    } finally {
      await page.eval(tab('lectures'))
      await page.waitFor(count('details.course'))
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
    // The list reloads once a summary closes.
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
})
