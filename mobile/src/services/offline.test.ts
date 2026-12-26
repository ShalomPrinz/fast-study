import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createFakeGateway, failure, json, type FakeRoute } from './fakeGateway'
import { createGateway, type Gateway } from './gateway'
import { lastOpenedCourse } from './lastOpened'
import { pdfPath, textPath, type LibraryLecture } from './library'
import {
  createOffline,
  downloadLecture,
  lectureState,
  onCopiesChanged,
  phoneCopies,
  openSummary,
  removeLecture,
  savedState,
  withSavedCopies,
  type Copies,
  type PhoneCopies,
} from './offline'
import { createPdfCache, lecturesOfKeys, pdfKey, type CopyStore } from './pdfCache'
import { createSummaryTexts } from './summaryText'
import { readTextVersions } from './textVersions'

const local = new Map<string, string>()
const storage = {
  getItem: (key: string) => local.get(key) ?? null,
  setItem: (key: string, value: string) => void local.set(key, value),
}

beforeEach(() => {
  local.clear()
  vi.stubGlobal('localStorage', storage)
})

function memoryStore(): CopyStore & { map: Map<string, Blob> } {
  const map = new Map<string, Blob>()
  return {
    map,
    match: async (key) => map.get(key) ?? null,
    put: async (key, blob) => void (map.delete(key), map.set(key, blob)),
    keys: async () => [...map.keys()],
    delete: async (key) => void map.delete(key),
  }
}

function setup() {
  const pdfStore = memoryStore()
  const textStore = memoryStore()
  const copies: Copies = {
    pdfs: createPdfCache(pdfStore),
    texts: createSummaryTexts(textStore),
  }
  return { pdfStore, textStore, copies }
}

const lecture = (name: string, mtime = 1, patch: Partial<LibraryLecture> = {}): LibraryLecture => ({
  course: 'Calc 1',
  name,
  kind: 'lecture',
  hasSummary: true,
  pdf: { size: 10, mtime },
  text: { size: 5, mtime },
  driveUrl: null,
  ...patch,
})

// A desktop whose every summary reads `content`, with `routes` overriding single paths.
function desktop(
  lectures: LibraryLecture[],
  content = 'v1',
  routes: Record<string, FakeRoute> = {},
) {
  const table: Record<string, FakeRoute> = {}
  for (const one of lectures) {
    table[`GET ${pdfPath(one).split('?')[0]}`] = () => new Response(`pdf ${content}`)
    table[`GET ${textPath(one).split('?')[0]}`] = () => json({ content: `text ${content}` })
  }
  const fake = createFakeGateway({ routes: { ...table, ...routes } })
  return {
    fake,
    gateway: createGateway({ baseUrl: 'https://pc:1', token: 't', fetch: fake.fetch }),
  }
}

const route = (path: string) => `GET ${path.split('?')[0]}`
const online = (gateway: Gateway) => ({ gateway: () => gateway })
const open = async (copies: Copies, one: LibraryLecture, gateway: Gateway | null) => {
  const pdf = await copies.pdfs.get(
    { ...one, pdf: one.pdf! },
    gateway && (() => gateway.blob(pdfPath(one), 'application/pdf')),
  )
  const read =
    gateway && (async () => (await gateway.get<{ content: string }>(textPath(one))).content)
  if (read) await copies.texts.save(one, read).catch(() => {})
  const text = await copies.texts.get(one, read)
  return [await pdf.text(), text]
}
const full = () => Promise.reject(Object.assign(new Error('full'), { name: 'QuotaExceededError' }))

describe('downloadLecture', () => {
  it('saves the PDF and the text, without downloading a PDF already there', async () => {
    const { copies } = setup()
    const one = lecture('L1')
    const { fake, gateway } = desktop([one])
    await open(copies, one, gateway)
    fake.requests.length = 0
    await downloadLecture(gateway, one, copies)
    expect(fake.requests.map((r) => new URL(r.url).pathname)).toEqual([textPath(one)])
    expect(await lectureState(one, copies)).toBe('saved')
    expect(await open(copies, one, null)).toEqual(['pdf v1', 'text v1'])
  })

  it('takes a lecture with no summary.md as complete with its PDF alone', async () => {
    const { copies, textStore } = setup()
    const one = lecture('L1', 1, { hasSummary: false, text: null })
    await downloadLecture(desktop([one]).gateway, one, copies)
    expect(textStore.map.size).toBe(0)
    expect(await lectureState(one, copies)).toBe('saved')
  })

  it('leaves nothing behind when the text is empty or a write fails', async () => {
    const { copies, pdfStore, textStore } = setup()
    const one = lecture('L1')
    const empty = desktop([one], 'v1', { [route(textPath(one))]: () => json({ content: '' }) })
    await expect(downloadLecture(empty.gateway, one, copies)).rejects.toThrow()
    expect(pdfStore.map.size).toBe(0)
    pdfStore.put = full
    await expect(downloadLecture(desktop([one]).gateway, one, copies)).rejects.toThrow('full')
    expect([textStore.map.size, readTextVersions().size]).toEqual([0, 0])
  })

  it('opens a saved lecture from its copy until it is downloaded again', async () => {
    const { copies, pdfStore, textStore } = setup()
    await downloadLecture(desktop([lecture('L1')]).gateway, lecture('L1'), copies)
    const newer = lecture('L1', 2)
    const { fake, gateway } = desktop([newer], 'v2')
    const versions = readTextVersions()
    const keys = [...pdfStore.map.keys()]
    expect(await open(copies, newer, gateway)).toEqual(['pdf v1', 'text v1'])
    expect(fake.requests).toEqual([])
    expect([readTextVersions(), [...pdfStore.map.keys()]]).toEqual([versions, keys])
    expect(await lectureState(newer, copies)).toBe('newer')
    await downloadLecture(gateway, newer, copies)
    expect(await lectureState(newer, copies)).toBe('saved')
    expect(await open(copies, newer, null)).toEqual(['pdf v2', 'text v2'])
    expect([pdfStore.map.size, textStore.map.size]).toEqual([1, 1])
  })

  it('fetches a missing text, and records what it got', async () => {
    const { copies, textStore } = setup()
    const one = lecture('L1')
    const { gateway } = desktop([one])
    await downloadLecture(gateway, one, copies)
    textStore.map.clear()
    expect(await lectureState(one, copies)).toBe('none')
    await open(copies, one, gateway)
    expect(await lectureState(one, copies)).toBe('saved')
  })

  it('keeps the old copy when an update cannot be written', async () => {
    const { copies, pdfStore } = setup()
    await downloadLecture(desktop([lecture('L1')]).gateway, lecture('L1'), copies)
    pdfStore.put = full
    const newer = lecture('L1', 2)
    await expect(downloadLecture(desktop([newer], 'v2').gateway, newer, copies)).rejects.toThrow()
    expect((await open(copies, newer, null))[0]).toBe('pdf v1')
    expect(await lectureState(newer, copies)).toBe('newer')
  })
})

describe('openSummary', () => {
  it('makes its course the last opened one, also from a saved copy with the computer off', async () => {
    const { copies } = setup()
    const one = lecture('L1')
    const { gateway } = desktop([one])
    await openSummary(gateway, { ...one, pdf: one.pdf! }, copies)
    expect(lastOpenedCourse()).toBe(one.course)
    local.clear()
    await openSummary(null, { ...one, pdf: one.pdf! }, copies)
    expect(lastOpenedCourse()).toBe(one.course)
  })

  const settled = () => new Promise((resolve) => setTimeout(resolve, 10))

  it('saves both files of the lecture it opens, then needs no computer', async () => {
    const { copies } = setup()
    const one = lecture('L1')
    const { fake, gateway } = desktop([one])
    const listed = { ...one, pdf: one.pdf! }
    expect(await (await openSummary(gateway, listed, copies)).text()).toBe('pdf v1')
    await settled()
    expect(await lectureState(one, copies)).toBe('saved')
    fake.requests.length = 0
    await openSummary(gateway, listed, copies)
    await settled()
    expect(fake.requests).toEqual([])
    expect(await open(copies, one, null)).toEqual(['pdf v1', 'text v1'])
  })

  it('shows a PDF the phone cannot save, and saves no text without it', async () => {
    const { copies, pdfStore, textStore } = setup()
    pdfStore.put = full
    const one = lecture('L1')
    const blob = await openSummary(desktop([one]).gateway, { ...one, pdf: one.pdf! }, copies)
    expect(await blob.text()).toBe('pdf v1')
    await settled()
    expect(textStore.map.size).toBe(0)
  })

  it('leaves no text behind when removed while it was read', async () => {
    const { copies, textStore } = setup()
    const one = lecture('L1')
    const held = gate<Response>()
    const { gateway } = desktop([one], 'v1', { [route(textPath(one))]: () => held.held })
    await openSummary(gateway, { ...one, pdf: one.pdf! }, copies)
    await settled()
    await removeLecture(one, copies)
    held.release(json({ content: 'text v1' }))
    await settled()
    expect([textStore.map.size, readTextVersions().size]).toEqual([0, 0])
  })

  it('keeps both kinds of copy an older app left, fetching no PDF again', async () => {
    const { copies, pdfStore, textStore } = setup()
    const prepared = lecture('P1')
    const opened = lecture('O1')
    for (const one of [prepared, opened]) {
      pdfStore.map.set(pdfKey({ ...one, pdf: one.pdf! }), new Blob(['pdf old']))
      textStore.map.set(textPath(one), new Blob(['text old']))
    }
    local.set('preparedLectures', JSON.stringify({ [textPath(prepared)]: prepared.text }))
    expect(await lectureState(prepared, copies)).toBe('saved')
    expect(await lectureState(opened, copies)).toBe('saved')
    const { fake, gateway } = desktop([prepared, opened], 'v2')
    for (const one of [prepared, opened]) {
      expect(await (await openSummary(gateway, { ...one, pdf: one.pdf! }, copies)).text()).toBe(
        'pdf old',
      )
    }
    await settled()
    // Only the text whose version was never recorded is read again.
    expect(fake.requests.map((r) => new URL(r.url).pathname)).toEqual([textPath(opened)])
    expect(await copies.texts.get(prepared, null)).toBe('text old')
    expect(await copies.texts.get(opened, null)).toBe('text v2')
    expect(await lectureState({ ...opened, text: { size: 9, mtime: 9 } }, copies)).toBe('newer')
  })

  it('leaves an old text beside its old PDF until the update', async () => {
    const { copies, pdfStore, textStore } = setup()
    const old = lecture('L1')
    pdfStore.map.set(pdfKey({ ...old, pdf: old.pdf! }), new Blob(['pdf old']))
    textStore.map.set(textPath(old), new Blob(['text old']))
    const newer = lecture('L1', 2)
    await openSummary(desktop([newer], 'v2').gateway, { ...newer, pdf: newer.pdf! }, copies)
    await settled()
    expect(await copies.texts.get(newer, null)).toBe('text old')
    expect(await lectureState(newer, copies)).toBe('newer')
  })
})

describe('onCopiesChanged', () => {
  it('runs after each opened, downloaded or removed copy is in or out', async () => {
    const { copies, pdfStore, textStore } = setup()
    const one = lecture('L1')
    const { gateway } = desktop([one])
    const seen: number[] = []
    const stop = onCopiesChanged(() => seen.push(pdfStore.map.size + textStore.map.size))
    await openSummary(gateway, { ...one, pdf: one.pdf! }, copies)
    await new Promise((resolve) => setTimeout(resolve, 10))
    await removeLecture(one, copies)
    await downloadLecture(gateway, one, copies)
    stop()
    await removeLecture(one, copies)
    expect(seen).toEqual([1, 2, 0, 2])
  })
})

describe('savedState', () => {
  it('tells apart none, saved and newer', async () => {
    const { copies } = setup()
    const one = lecture('L1')
    const { gateway } = desktop([one])
    expect(await lectureState(one, copies)).toBe('none')
    await downloadLecture(gateway, one, copies)
    const read = await phoneCopies(copies)
    expect(savedState(one, read)).toBe('saved')
    expect(savedState({ ...one, text: { size: 6, mtime: 2 } }, read)).toBe('newer')
    // The computer is rendering it again; or it was rebuilt from keys, with no text version.
    expect(savedState({ ...one, pdf: null }, read)).toBe('saved')
    expect(savedState({ ...one, text: null }, read)).toBe('saved')
    expect(savedState({ ...one, kind: 'recitation' }, read)).toBe('none')
  })

  it('never calls a lecture rebuilt from keys newer', async () => {
    const { copies } = setup()
    const one = lecture('L1', 1, { hasSummary: false, text: null })
    await downloadLecture(desktop([one]).gateway, one, copies)
    const [rebuilt] = lecturesOfKeys(await copies.pdfs.keys())
    expect(await lectureState(rebuilt, copies)).toBe('saved')
  })
})

describe('removeLecture', () => {
  it('drops both copies and the record of a Hebrew recitation, not the lecture of its name', async () => {
    const { copies, pdfStore, textStore } = setup()
    const plain = lecture('הרצאה 1 (א)', 1, { course: 'חדו"א 1 & 2?' })
    const recitation = { ...plain, kind: 'recitation' as const }
    const { gateway } = desktop([plain, recitation])
    await downloadLecture(gateway, plain, copies)
    await downloadLecture(gateway, recitation, copies)
    await removeLecture(recitation, copies)
    expect([pdfStore.map.size, textStore.map.size, readTextVersions().size]).toEqual([1, 1, 1])
    expect(await lectureState(plain, copies)).toBe('saved')
  })
})

describe('createOffline', () => {
  const lectures = [lecture('L1'), lecture('L2'), lecture('L3')]
  const run = async (gateway: Gateway, copies: Copies) => {
    const offline = createOffline(online(gateway), copies)
    offline.tick(lectures, true)
    await offline.download(lectures)
    return offline
  }

  it('saves the ticked lectures one by one, unticking each', async () => {
    const { copies } = setup()
    const offline = createOffline(online(desktop(lectures).gateway), copies)
    const seen: (number | undefined)[] = []
    offline.subscribe(() => seen.push(offline.state().run?.done))
    offline.tick(lectures, true)
    const first = offline.download(lectures.slice(1))
    await offline.download(lectures)
    await first
    expect(offline.state()).toMatchObject({
      run: null,
      outcome: { saved: 2, failed: 0, reason: 'finished' },
    })
    expect(offline.state().ticked.size).toBe(0)
    expect(seen).toContain(1)
    expect(await lectureState(lectures[0], copies)).toBe('none')
  })

  it('goes past one lecture’s failure, leaving it ticked', async () => {
    const { gateway } = desktop(lectures, 'v1', {
      [route(textPath(lectures[1]))]: () => failure(500, 'boom'),
    })
    const offline = await run(gateway, setup().copies)
    expect(offline.state().outcome).toEqual({ saved: 2, failed: 1, reason: 'finished' })
    expect([...offline.state().ticked]).toEqual([textPath(lectures[1])])
  })

  it('stops when the phone is out of space', async () => {
    const { copies, pdfStore } = setup()
    pdfStore.put = full
    const offline = await run(desktop(lectures).gateway, copies)
    expect(offline.state().outcome).toEqual({ saved: 0, failed: 0, reason: 'no_space' })
    expect(offline.state().ticked.size).toBe(3)
  })

  it('stops when the desktop goes away mid-run', async () => {
    const { fake, gateway } = desktop(lectures, 'v1', {
      [route(pdfPath(lectures[0]))]: () => {
        queueMicrotask(() => (fake.offline = true))
        return new Response('pdf')
      },
    })
    const offline = await run(gateway, setup().copies)
    expect(offline.state().outcome).toEqual({ saved: 1, failed: 0, reason: 'offline' })
  })

  it('stops on a refused token, and when there is no gateway', async () => {
    const refused = desktop(lectures, 'v1', {
      [route(textPath(lectures[0]))]: () => failure(401, 'unauthorized'),
    })
    expect((await run(refused.gateway, setup().copies)).state().outcome?.reason).toBe('offline')
    const gone = createOffline({ gateway: () => null }, setup().copies)
    gone.tick(lectures, true)
    await gone.download(lectures)
    expect(gone.state().outcome).toEqual({ saved: 0, failed: 0, reason: 'offline' })
  })

  it('stops after the current lecture when asked', async () => {
    const offline = createOffline(online(desktop(lectures).gateway), setup().copies)
    offline.tick(lectures, true)
    const done = offline.download(lectures)
    offline.stop()
    await done
    expect(offline.state().outcome).toEqual({ saved: 1, failed: 0, reason: 'stopped' })
    expect(offline.state().ticked.size).toBe(2)
  })
})

// A promise a test settles by hand.
function gate<T = void>() {
  let release!: (value: T) => void
  const held = new Promise<T>((resolve) => (release = resolve))
  return { held, release }
}

// Holds the store's next put; `reached` resolves once it is asked for.
function holdPut(store: CopyStore) {
  const { put } = store
  const reached = gate()
  const go = gate()
  store.put = async (key, blob) => {
    store.put = put
    reached.release()
    await go.held
    await put(key, blob)
  }
  return { reached: reached.held, release: () => go.release() }
}

describe('an open racing a download or a remove', () => {
  const old = lecture('L1')
  const newer = lecture('L1', 2)
  const listed = { ...old, pdf: old.pdf! }

  it('writes no PDF or text it fetched before the lecture was downloaded', async () => {
    const { copies, pdfStore } = setup()
    const pdf = gate<Blob>()
    const text = gate<string>()
    const opening = Promise.all([
      copies.pdfs.get(listed, () => pdf.held),
      copies.texts.save(old, () => text.held),
    ])
    await downloadLecture(desktop([newer], 'v2').gateway, newer, copies)
    pdf.release(new Blob(['pdf v1']))
    text.release('text v1')
    await opening
    expect(pdfStore.map.size).toBe(1)
    expect(await open(copies, newer, null)).toEqual(['pdf v2', 'text v2'])
    expect(await lectureState(newer, copies)).toBe('saved')
  })

  it.each(['pdfStore', 'textStore'] as const)(
    'ends with the downloaded copies when its write to the %s is under way',
    async (name) => {
      const stores = setup()
      const { copies } = stores
      const held = holdPut(stores[name])
      const opening = open(copies, old, desktop([old]).gateway)
      await held.reached
      const downloading = downloadLecture(desktop([newer], 'v2').gateway, newer, copies)
      await new Promise((resolve) => setTimeout(resolve, 10))
      held.release()
      await Promise.all([opening, downloading])
      expect(await open(copies, newer, null)).toEqual(['pdf v2', 'text v2'])
      expect([stores.pdfStore.map.size, stores.textStore.map.size]).toEqual([1, 1])
    },
  )

  it('leaves no PDF behind when removed while it was written', async () => {
    const { copies, pdfStore } = setup()
    const held = holdPut(pdfStore)
    const opening = copies.pdfs.get(listed, async () => new Blob(['pdf v1']))
    await held.reached
    const removing = removeLecture(old, copies)
    await new Promise((resolve) => setTimeout(resolve, 10))
    held.release()
    await Promise.all([opening, removing])
    expect(pdfStore.map.size).toBe(0)
  })

  it('does not bring back a lecture removed while its text was written', async () => {
    const { copies, textStore } = setup()
    const { gateway } = desktop([old])
    await downloadLecture(gateway, old, copies)
    textStore.map.clear()
    const held = holdPut(textStore)
    const opening = copies.texts.save(old, async () => 'text v1')
    await held.reached
    const removing = removeLecture(old, copies)
    await new Promise((resolve) => setTimeout(resolve, 10))
    held.release()
    await Promise.all([opening, removing])
    expect([readTextVersions().size, textStore.map.size]).toEqual([0, 0])
  })
})

describe('a summary.md gone from the computer', () => {
  it('drops the old text once the new PDF is in, not before', async () => {
    const { copies, pdfStore, textStore } = setup()
    await downloadLecture(desktop([lecture('L1')]).gateway, lecture('L1'), copies)
    const bare = lecture('L1', 2, { hasSummary: false, text: null })
    const { put } = pdfStore
    pdfStore.put = full
    await expect(downloadLecture(desktop([bare], 'v2').gateway, bare, copies)).rejects.toThrow()
    expect(textStore.map.size).toBe(1)
    pdfStore.put = put
    await downloadLecture(desktop([bare], 'v2').gateway, bare, copies)
    expect(textStore.map.size).toBe(0)
    expect(await lectureState(bare, copies)).toBe('saved')
  })
})

describe('a save run and persistent storage', () => {
  it.each([
    ['refused', () => Promise.resolve(false)],
    ['rejected', () => Promise.reject(new Error('no'))],
    ['never answered', () => new Promise<boolean>(() => {})],
  ])('asks once and goes on when %s', async (_, answer) => {
    const persist = vi.fn(answer)
    vi.stubGlobal('navigator', { storage: { persist } })
    const lectures = [lecture('L1'), lecture('L2')]
    const offline = createOffline(online(desktop(lectures).gateway), setup().copies)
    await offline.download([])
    expect(persist).not.toHaveBeenCalled()
    await offline.download(lectures)
    expect(persist).toHaveBeenCalledTimes(1)
    expect(offline.state().outcome?.saved).toBe(2)
  })
})

describe('the last run’s outcome', () => {
  it('stays through the run’s own unticking, and goes at the user’s tick', async () => {
    const lectures = [lecture('L1'), lecture('L2')]
    const offline = createOffline(online(desktop(lectures).gateway), setup().copies)
    offline.tick(lectures, true)
    await offline.download(lectures)
    expect(offline.state().outcome).toMatchObject({ saved: 2 })
    offline.tick([lectures[1]], true)
    expect(offline.state().outcome).toBeNull()
  })

  it('goes as a removal starts', async () => {
    const lectures = [lecture('L1'), lecture('L2')]
    const offline = createOffline(online(desktop(lectures).gateway), setup().copies)
    offline.tick(lectures, true)
    await offline.download(lectures)
    const removing = offline.remove([lectures[0]])
    expect(offline.state().outcome).toBeNull()
    await removing
    expect(offline.state().outcome).toBeNull()
  })
})

describe('a removal', () => {
  const lectures = [lecture('L1'), lecture('L2'), lecture('L3')]
  const saved = async () => {
    const stores = setup()
    const offline = createOffline(online(desktop(lectures).gateway), stores.copies)
    offline.tick(lectures, true)
    await offline.download(lectures)
    return { ...stores, offline }
  }
  const names = () => [...readTextVersions().keys()]

  it('locks out a download and another removal until it ends', async () => {
    const { offline } = await saved()
    const removing = offline.remove([lectures[0], lectures[1]])
    offline.tick([lectures[0]], true)
    await offline.download(lectures)
    await offline.remove([lectures[2]])
    expect(offline.state()).toMatchObject({ removing: true, run: null })
    await removing
    expect(offline.state().removing).toBe(false)
    expect(names()).toEqual([textPath(lectures[2])])
  })

  it('does nothing while a run is on', async () => {
    const { offline } = await saved()
    offline.tick([lectures[0]], true)
    const done = offline.download(lectures)
    await offline.remove(lectures)
    expect(offline.state().removing).toBe(false)
    await done
    expect(names()).toHaveLength(3)
  })

  it('goes past a failure and answers how many failed', async () => {
    const { offline, pdfStore } = await saved()
    const drop = pdfStore.delete
    let calls = 0
    pdfStore.delete = async (key) => {
      if (++calls === 2) throw new Error('locked')
      await drop(key)
    }
    expect(await offline.remove(lectures)).toBe(1)
    expect(offline.state()).toMatchObject({ removing: false })
    expect(names()).toEqual([textPath(lectures[1])])
    pdfStore.delete = drop
    expect(await offline.remove([lectures[1]])).toBe(0)
    expect(names()).toEqual([])
  })

  it('shows a late subscriber that it is on, then how it ended', async () => {
    const { offline } = await saved()
    const removing = offline.remove(lectures)
    const seen: boolean[] = []
    offline.subscribe(() => seen.push(offline.state().removing))
    expect(offline.state().removing).toBe(true)
    await removing
    expect(seen.at(-1)).toBe(false)
    expect(seen.slice(0, -1).every(Boolean)).toBe(true)
  })
})

describe('withSavedCopies', () => {
  const key = pdfKey({ ...lecture('L1'), pdf: { size: 10, mtime: 3 } })
  const copies = (patch: Partial<PhoneCopies> = {}): PhoneCopies => ({
    pdfKeys: new Set([key]),
    pdfPaths: new Set([pdfPath(lecture('L1'))]),
    textKeys: new Set([textPath(lecture('L1'))]),
    textVersions: new Map(),
    ...patch,
  })
  const tree = (one: LibraryLecture) => [{ name: 'Calc 1', lectures: [one], recitations: [] }]

  it('gives a saved lecture with no PDF the saved copy version and no text version', () => {
    const one = lecture('L1', 4, { pdf: null, hasSummary: false, driveUrl: 'https://drive/x' })
    expect(withSavedCopies(tree(one), copies())).toEqual(
      tree({ ...one, pdf: { size: 10, mtime: 3 }, text: null, hasSummary: true }),
    )
  })

  it('gives it no summary text when none is saved', () => {
    const one = lecture('L1', 4, { pdf: null })
    const [course] = withSavedCopies(tree(one), copies({ textKeys: new Set() }))
    expect(course.lectures[0].hasSummary).toBe(false)
  })

  it('leaves a lecture that has a PDF, has no copy or is another kind', () => {
    const one = lecture('L1', 4, { pdf: null })
    const listed = tree(lecture('L1', 4))
    expect(withSavedCopies(listed, copies())).toEqual(listed)
    expect(withSavedCopies(tree(one), copies({ pdfKeys: new Set() }))).toEqual(tree(one))
    const recitation = tree(lecture('L1', 4, { pdf: null, kind: 'recitation' }))
    expect(withSavedCopies(recitation, copies())).toEqual(recitation)
  })
})
