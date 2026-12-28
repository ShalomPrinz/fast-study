// The emulator, driven with adb, and the app's WebView with the Chrome DevTools Protocol, which a
// debug build exposes. Test-only: the shipped app has no hook for any of this.
import { execFile } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

export const APP_ID = 'com.faststudy.companion'
const CDP_PORT = 9222

const run = promisify(execFile)
const MAX_BUFFER = 64 * 1024 * 1024

// Async, so the fake gateway in this same process keeps answering the app meanwhile.
export async function adb(...args: string[]): Promise<string> {
  const { stdout } = await run('adb', args, { encoding: 'utf8', maxBuffer: MAX_BUFFER })
  return stdout.trim()
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function until<T>(
  what: string,
  timeoutMs: number,
  probe: () => Promise<T | null>,
): Promise<T> {
  const deadline = Date.now() + timeoutMs
  let last: unknown = null
  while (Date.now() < deadline) {
    try {
      const value = await probe()
      // Truthy only: a count of 0 is not there yet.
      if (value) return value
    } catch (err) {
      last = err
    }
    await sleep(250)
  }
  throw new Error(`Timed out waiting for ${what}${last ? `: ${String(last)}` : ''}`)
}

// Keeps a system dialog, such as an emulator's launcher not responding, from covering the app.
export async function quietSystemDialogs(): Promise<void> {
  await adb('shell', 'settings', 'put', 'global', 'hide_error_dialogs', '1')
  await adb('shell', 'am', 'broadcast', '-a', 'android.intent.action.CLOSE_SYSTEM_DIALOGS')
}

// A fresh install's state: no pairing, no last course, the given app language.
export async function resetApp(locale: string): Promise<void> {
  await adb('shell', 'am', 'force-stop', APP_ID)
  await adb('shell', 'pm', 'clear', APP_ID)
  await adb('shell', 'cmd', 'locale', 'set-app-locales', APP_ID, '--locales', locale)
  // The new language reaches the app asynchronously and restarts it if it runs by then, so let it
  // land first and start from a stopped app.
  await sleep(3000)
  await adb('shell', 'am', 'force-stop', APP_ID)
}

export async function launch(): Promise<void> {
  await adb('shell', 'am', 'start', '-W', '-n', `${APP_ID}/.MainActivity`)
}

// Shares into the app the way another app's share sheet does.
export async function shareText(text: string): Promise<void> {
  await adb(
    'shell',
    'am',
    'start',
    '-W',
    '-a',
    'android.intent.action.SEND',
    '-t',
    'text/plain',
    '--es',
    'android.intent.extra.TEXT',
    `'${text}'`,
    '-n',
    `${APP_ID}/.MainActivity`,
  )
}

// Turns Wi-Fi on or off, beside the emulator's mobile data, and waits until the apps' network is that one.
export async function wifi(on: boolean): Promise<void> {
  await adb('shell', 'svc', 'wifi', on ? 'enable' : 'disable')
  const wanted = on ? 'WIFI' : 'CELLULAR'
  await until(`${wanted} as the active network`, 60_000, async () => {
    const dump = await adb('shell', 'dumpsys', 'connectivity')
    const id = /Active default network: (\d+)/.exec(dump)?.[1]
    const agent = dump.split('\n').find((line) => line.includes(`NetworkAgentInfo{network{${id}}`))
    return agent?.includes(`Transports: ${wanted}`) || null
  })
}

// What the device logged lately, for a failure's report: the app's crashes and the WebView's own lines.
export async function recentLogcat(): Promise<string> {
  const lines = await adb(
    'logcat',
    '-d',
    '-t',
    '300',
    '-v',
    'brief',
    'AndroidRuntime:E',
    'chromium:*',
    'Capacitor:*',
    'Capacitor/Console:*',
    'ActivityManager:I',
    '*:S',
  )
  return lines
}

// One file, by a file:// URI the app only names: am has no URI-list extra for SEND_MULTIPLE.
export async function shareFile(path: string, type: string): Promise<void> {
  await adb(
    'shell',
    'am',
    'start',
    '-W',
    '-a',
    'android.intent.action.SEND',
    '-t',
    type,
    '--eu',
    'android.intent.extra.STREAM',
    `file://${path}`,
    '-n',
    `${APP_ID}/.MainActivity`,
  )
}

// Waits until the window in front matches `name`.
export async function focusedWindow(name: RegExp): Promise<void> {
  await until(`a focused window like ${name}`, 15_000, async () => {
    const windows = await adb('shell', 'dumpsys', 'window')
    return name.test(/mCurrentFocus=.*/.exec(windows)?.[0] ?? '') || null
  })
}

// Taps the text `label` in any app's window, such as an entry of the share sheet.
export async function tapText(label: string): Promise<void> {
  const [x1, y1, x2, y2] = await until(`"${label}" on the screen`, 20_000, async () => {
    const xml = await adb('exec-out', 'uiautomator', 'dump', '/dev/tty')
    const node = new RegExp(`text="${label}"[^>]*bounds="\\[(\\d+),(\\d+)\\]\\[(\\d+),(\\d+)\\]"`)
    return node.exec(xml)?.slice(1).map(Number) ?? null
  })
  await adb('shell', 'input', 'tap', `${(x1 + x2) / 2}`, `${(y1 + y2) / 2}`)
}

// Taps an element of the page as a finger does, so Android opens its keyboard for a field.
export async function tapElement(page: Page, selector: string): Promise<void> {
  const [left, top] = await until('the WebView on the screen', 20_000, async () => {
    const xml = await adb('exec-out', 'uiautomator', 'dump', '/dev/tty')
    const view = /class="android\.webkit\.WebView"[^>]*bounds="\[(\d+),(\d+)\]/.exec(xml)
    return view?.slice(1).map(Number) ?? null
  })
  const [x, y] = await page.eval<[number, number]>(`(() => {
    const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect()
    return [box.x + box.width / 2, box.y + box.height / 2].map((n) => n * devicePixelRatio)
  })()`)
  await adb('shell', 'input', 'tap', `${Math.round(left + x)}`, `${Math.round(top + y)}`)
}

// Lets the on-screen keyboard open beside the emulator's hardware one.
export async function allowKeyboard(): Promise<void> {
  await adb('shell', 'settings', 'put', 'secure', 'show_ime_with_hard_keyboard', '1')
}

export async function keyboard(shown: boolean): Promise<void> {
  await until(
    `the keyboard ${shown ? 'open' : 'closed'}`,
    20_000,
    async () => /mInputShown=true/.test(await adb('shell', 'dumpsys', 'input_method')) === shown,
  )
}

export async function screenshot(dir: string, name: string): Promise<void> {
  await mkdir(dir, { recursive: true })
  const { stdout } = await run('adb', ['exec-out', 'screencap', '-p'], {
    encoding: 'buffer',
    maxBuffer: MAX_BUFFER,
  })
  await writeFile(join(dir, `${name}.png`), stdout)
}

export interface Page {
  // The page's console and its reloads since attaching, newest last, for a failure's report.
  log: string[]
  // Evaluates `expression` in the page, awaiting a promise, and returns its JSON value.
  eval<T = unknown>(expression: string): Promise<T>
  // Waits until `expression` is truthy and returns it.
  waitFor<T = unknown>(expression: string, timeoutMs?: number): Promise<T>
  // Resolves once the page has gone `quietMs` without loading again: a fresh install's first start
  // can reload the WebView a moment after it opens.
  settle(quietMs?: number): Promise<void>
  close(): void
}

// Attaches to the app's WebView page: its devtools socket is per process, so this follows a restart.
export async function attach(): Promise<Page> {
  const pid = await until(
    'the app process',
    30_000,
    async () => (await adb('shell', 'pidof', APP_ID)) || null,
  )
  await adb('forward', `tcp:${CDP_PORT}`, `localabstract:webview_devtools_remote_${pid}`)
  const target = await until('the WebView page', 30_000, async () => {
    const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)
    const pages = (await res.json()) as {
      type: string
      url: string
      webSocketDebuggerUrl: string
    }[]
    return pages.find((p) => p.type === 'page' && p.url.startsWith('https://localhost')) ?? null
  })
  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true })
    socket.addEventListener('error', reject, { once: true })
  })
  let next = 0
  const pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>()
  const log: string[] = []
  let loads = 0
  socket.addEventListener('message', (event) => {
    const msg = JSON.parse(String(event.data)) as {
      id?: number
      method?: string
      params?: { type?: string; args?: { value?: unknown; description?: string }[] }
      result?: unknown
      error?: { message: string }
    }
    // Errors and warnings only: Capacitor's debug build logs every plugin call.
    if (
      msg.method === 'Runtime.consoleAPICalled' &&
      (msg.params?.type === 'error' || msg.params?.type === 'warning')
    ) {
      const args = msg.params?.args?.map((a) => a.description ?? JSON.stringify(a.value)) ?? []
      log.push(`console.${msg.params?.type}: ${args.join(' ')}`)
    } else if (msg.method === 'Runtime.executionContextCreated') {
      loads++
      log.push('page context created')
    } else if (msg.method === 'Runtime.exceptionThrown') {
      log.push(`exception: ${JSON.stringify(msg.params).slice(0, 500)}`)
    }
    const waiter = msg.id === undefined ? undefined : pending.get(msg.id)
    if (!waiter) return
    pending.delete(msg.id!)
    if (msg.error) waiter.reject(new Error(msg.error.message))
    else waiter.resolve(msg.result)
  })
  const send = (method: string, params: object) =>
    new Promise<unknown>((resolve, reject) => {
      const id = ++next
      pending.set(id, { resolve, reject })
      socket.send(JSON.stringify({ id, method, params }))
    })

  await send('Runtime.enable', {})
  const page: Page = {
    log,
    async eval<T>(expression: string) {
      const result = (await send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
      })) as {
        result: { value?: unknown }
        exceptionDetails?: { exception?: { description?: string }; text: string }
      }
      if (result.exceptionDetails) {
        throw new Error(
          result.exceptionDetails.exception?.description ?? result.exceptionDetails.text,
        )
      }
      return result.result.value as T
    },
    waitFor<T>(expression: string, timeoutMs = 20_000) {
      return until(expression, timeoutMs, () => page.eval<T | null>(expression))
    },
    async settle(quietMs = 3000) {
      await until('the page to stop reloading', 60_000, async () => {
        const before = loads
        await sleep(quietMs)
        return loads === before && (await page.eval('document.readyState')) === 'complete'
      })
    },
    close: () => socket.close(),
  }
  return page
}
