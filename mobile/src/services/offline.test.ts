import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createFakeGateway, failure, json, type FakeRoute } from './fakeGateway'
import { createGateway, type Gateway } from './gateway'
import { pdfPath, textPath, type LibraryLecture } from './library'
import {
  createOffline,
  lectureState,
  phoneCopies,
  prepareLecture,
  preparedElsewhere,
  removeLecture,
  savedState,
  withSavedCopies,
  type Copies,
  type PhoneCopies,
} from './offline'
import { createPdfCache, KEEP, pdfKey, type CopyStore } from './pdfCache'
import { readPrepared } from './prepared'
import { createSummaryTexts } from './summaryText'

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
  const text = await copies.texts.get(
    one,
    gateway && (async () => (await gateway.get<{ content: string }>(textPath(one))).content),
  )
  return [await pdf.text(), text]
}
const full = () => Promise.reject(Object.assign(new Error('full'), { name: 'QuotaExceededError' }))

describe('prepareLecture', () => {
  it('saves the PDF and the text, without downloading a PDF already there', async () => {
    const { copies } = setup()
    const one = lecture('L1')
    const { fake, gateway } = desktop([one])
    await open(copies, one, gateway)
    fake.requests.length = 0
    await prepareLecture(gateway, one, copies)
    expect(fake.requests.map((r) => new URL(r.url).pathname)).toEqual([textPath(one)])
    expect(await lectureState(one, copies)).toBe('saved')
    expect(await open(copies, one, null)).toEqual(['pdf v1', 'text v1'])
  })

  it('takes a lecture with no summary.md as complete with its PDF alone', async () => {
    const { copies, textStore } = setup()
    const one = lecture('L1', 1, { hasSummary: false, text: null })
    await prepareLecture(desktop([one]).gateway, one, copies)
    expect(textStore.map.size).toBe(0)
    expect(await lectureState(one, copies)).toBe('saved')
  })

  it('leaves a lecture unprepared when its text is empty or a write fails', async () => {
    const { copies, pdfStore } = setup()
    const one = lecture('L1')
    const empty = desktop([one], 'v1', { [route(textPath(one))]: () => json({ content: '' }) })
    await expect(prepareLecture(empty.gateway, one, copies)).rejects.toThrow()
    expect(pdfStore.map.size).toBe(0)
    pdfStore.put = full
    await expect(prepareLecture(desktop([one]).gateway, one, copies)).rejects.toThrow('full')
    expect(readPrepared().size).toBe(0)
  })

  it('reports a record that cannot be written', async () => {
    const { copies, pdfStore } = setup()
    const setItem = () => {
      throw new Error('full')
    }
    vi.stubGlobal('localStorage', { ...storage, setItem })
    await expect(
      prepareLecture(desktop([lecture('L1')]).gateway, lecture('L1'), copies),
    ).rejects.toThrow('full')
    expect(pdfStore.map.size).toBe(0)
  })

  it('reads a missing or corrupt record as empty', () => {
    for (const stored of ['{', '[1]', 'null', '{"/other":null}']) {
      local.set('preparedLectures', stored)
      expect(readPrepared().size).toBe(0)
    }
    vi.stubGlobal('localStorage', undefined)
    expect(readPrepared().size).toBe(0)
  })

  it('keeps 150 prepared lectures beside 100 opened ones', async () => {
    const { copies, pdfStore, textStore } = setup()
    const prepared = Array.from({ length: 150 }, (_, i) => lecture(`P${i}`))
    const opened = Array.from({ length: KEEP + 1 }, (_, i) => lecture(`O${i}`))
    const { gateway } = desktop([...prepared, ...opened])
    for (const one of prepared) await prepareLecture(gateway, one, copies)
    for (const one of opened) await open(copies, one, gateway)
    expect([pdfStore.map.size, textStore.map.size]).toEqual([250, 250])
    for (const one of prepared) expect(await lectureState(one, copies)).toBe('saved')
    await expect(open(copies, opened[0], null)).rejects.toThrow()
  })

  it('frees the place of an opened lecture that is then prepared', async () => {
    const { copies, pdfStore, textStore } = setup()
    const opened = Array.from({ length: KEEP + 1 }, (_, i) => lecture(`O${i}`))
    const { gateway } = desktop(opened)
    for (const one of opened.slice(0, KEEP)) await open(copies, one, gateway)
    await prepareLecture(gateway, opened[0], copies)
    await open(copies, opened[KEEP], gateway)
    expect([pdfStore.map.size, textStore.map.size]).toEqual([KEEP + 1, KEEP + 1])
    expect(await open(copies, opened[1], null)).toEqual(['pdf v1', 'text v1'])
  })

  it('opens a prepared lecture from its copy until it is prepared again', async () => {
    const { copies, pdfStore, textStore } = setup()
    await prepareLecture(desktop([lecture('L1')]).gateway, lecture('L1'), copies)
    const newer = lecture('L1', 2)
    const { fake, gateway } = desktop([newer], 'v2')
    const record = local.get('preparedLectures')
    const keys = [...pdfStore.map.keys()]
    expect(await open(copies, newer, gateway)).toEqual(['pdf v1', 'text v1'])
    expect(fake.requests).toEqual([])
    expect([local.get('preparedLectures'), [...pdfStore.map.keys()]]).toEqual([record, keys])
    expect(await lectureState(newer, copies)).toBe('newer')
    await prepareLecture(gateway, newer, copies)
    expect(await lectureState(newer, copies)).toBe('saved')
    expect(await open(copies, newer, null)).toEqual(['pdf v2', 'text v2'])
    expect([pdfStore.map.size, textStore.map.size]).toEqual([1, 1])
  })

  it('fetches what a prepared lecture is missing, and records the text it got', async () => {
    const { copies, textStore } = setup()
    const one = lecture('L1')
    const { gateway } = desktop([one])
    await prepareLecture(gateway, one, copies)
    textStore.map.clear()
    expect(await lectureState(one, copies)).toBe('newer')
    await open(copies, one, gateway)
    expect(await lectureState(one, copies)).toBe('saved')
  })

  it('keeps the old copy when an update cannot be written', async () => {
    const { copies, pdfStore } = setup()
    await prepareLecture(desktop([lecture('L1')]).gateway, lecture('L1'), copies)
    pdfStore.put = full
    const newer = lecture('L1', 2)
    await expect(prepareLecture(desktop([newer], 'v2').gateway, newer, copies)).rejects.toThrow()
    expect((await open(copies, newer, null))[0]).toBe('pdf v1')
    expect(await lectureState(newer, copies)).toBe('newer')
  })
})

describe('savedState', () => {
  it('tells apart none, saved and newer', async () => {
    const { copies } = setup()
    const one = lecture('L1')
    const { gateway } = desktop([one])
    await open(copies, one, gateway)
    expect(await lectureState(one, copies)).toBe('none')
    await prepareLecture(gateway, one, copies)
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
    await prepareLecture(desktop([one]).gateway, one, copies)
    const [rebuilt] = await copies.pdfs.saved()
    expect(await lectureState(rebuilt, copies)).toBe('saved')
  })
})

describe('removeLecture', () => {
  it('drops both copies and the record of a Hebrew recitation, not the lecture of its name', async () => {
    const { copies, pdfStore, textStore } = setup()
    const plain = lecture('הרצאה 1 (א)', 1, { course: 'חדו"א 1 & 2?' })
    const recitation = { ...plain, kind: 'recitation' as const }
    const { gateway } = desktop([plain, recitation])
    await prepareLecture(gateway, plain, copies)
    await prepareLecture(gateway, recitation, copies)
    expect(preparedElsewhere([plain], await phoneCopies(copies))).toEqual([
      { course: plain.course, name: plain.name, kind: 'recitation' },
    ])
    await removeLecture(recitation, copies)
    expect([pdfStore.map.size, textStore.map.size, readPrepared().size]).toEqual([1, 1, 1])
    expect(await lectureState(plain, copies)).toBe('saved')
  })
})

describe('createOffline', () => {
  const lectures = [lecture('L1'), lecture('L2'), lecture('L3')]
  const run = async (gateway: Gateway, copies: Copies) => {
    const offline = createOffline(online(gateway), copies)
    offline.tick(lectures, true)
    await offline.save(lectures)
    return offline
  }

  it('saves the ticked lectures one by one, unticking each', async () => {
    const { copies } = setup()
    const offline = createOffline(online(desktop(lectures).gateway), copies)
    const seen: (number | undefined)[] = []
    offline.subscribe(() => seen.push(offline.state().run?.done))
    offline.tick(lectures.slice(1), true)
    const first = offline.save(lectures)
    await offline.save(lectures)
    await first
    expect(offline.state()).toMatchObject({
      run: null,
      outcome: { saved: 2, failed: 0, reason: 'finished' },
      changes: 2,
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
    await gone.save(lectures)
    expect(gone.state().outcome).toEqual({ saved: 0, failed: 0, reason: 'offline' })
  })

  it('stops after the current lecture when asked', async () => {
    const offline = createOffline(online(desktop(lectures).gateway), setup().copies)
    offline.tick(lectures, true)
    const done = offline.save(lectures)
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

describe('an open racing a prepare or a remove', () => {
  const old = lecture('L1')
  const newer = lecture('L1', 2)
  const listed = { ...old, pdf: old.pdf! }

  it('writes no PDF or text it fetched before the lecture was prepared', async () => {
    const { copies, pdfStore } = setup()
    const pdf = gate<Blob>()
    const text = gate<string>()
    const opening = Promise.all([
      copies.pdfs.get(listed, () => pdf.held),
      copies.texts.get(old, () => text.held),
    ])
    await prepareLecture(desktop([newer], 'v2').gateway, newer, copies)
    pdf.release(new Blob(['pdf v1']))
    text.release('text v1')
    await opening
    expect(pdfStore.map.size).toBe(1)
    expect(await open(copies, newer, null)).toEqual(['pdf v2', 'text v2'])
    expect(await lectureState(newer, copies)).toBe('saved')
  })

  it.each(['pdfStore', 'textStore'] as const)(
    'ends with the prepared copies when its write to the %s is under way',
    async (name) => {
      const stores = setup()
      const { copies } = stores
      const held = holdPut(stores[name])
      const opening = open(copies, old, desktop([old]).gateway)
      await held.reached
      const preparing = prepareLecture(desktop([newer], 'v2').gateway, newer, copies)
      await new Promise((resolve) => setTimeout(resolve, 10))
      held.release()
      await Promise.all([opening, preparing])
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
    await prepareLecture(gateway, old, copies)
    textStore.map.clear()
    const held = holdPut(textStore)
    const opening = copies.texts.get(old, async () => 'text v1')
    await held.reached
    const removing = removeLecture(old, copies)
    await new Promise((resolve) => setTimeout(resolve, 10))
    held.release()
    await Promise.all([opening, removing])
    expect([readPrepared().size, textStore.map.size]).toEqual([0, 0])
  })
})

describe('a summary.md gone from the computer', () => {
  it('drops the old text once the new PDF is in, not before', async () => {
    const { copies, pdfStore, textStore } = setup()
    await prepareLecture(desktop([lecture('L1')]).gateway, lecture('L1'), copies)
    const bare = lecture('L1', 2, { hasSummary: false, text: null })
    const { put } = pdfStore
    pdfStore.put = full
    await expect(prepareLecture(desktop([bare], 'v2').gateway, bare, copies)).rejects.toThrow()
    expect(textStore.map.size).toBe(1)
    pdfStore.put = put
    await prepareLecture(desktop([bare], 'v2').gateway, bare, copies)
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
    await offline.save(lectures)
    expect(persist).not.toHaveBeenCalled()
    offline.tick(lectures, true)
    await offline.save(lectures)
    expect(persist).toHaveBeenCalledTimes(1)
    expect(offline.state().outcome?.saved).toBe(2)
  })
})

describe('the last run’s outcome', () => {
  it('stays through the run’s own unticking, and goes at the user’s tick', async () => {
    const lectures = [lecture('L1'), lecture('L2')]
    const offline = createOffline(online(desktop(lectures).gateway), setup().copies)
    offline.tick(lectures, true)
    await offline.save(lectures)
    expect(offline.state().outcome).toMatchObject({ saved: 2 })
    offline.tick([lectures[1]], true)
    expect(offline.state().outcome).toBeNull()
  })

  it('goes as a removal starts', async () => {
    const lectures = [lecture('L1'), lecture('L2')]
    const offline = createOffline(online(desktop(lectures).gateway), setup().copies)
    offline.tick(lectures, true)
    await offline.save(lectures)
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
    await offline.save(lectures)
    return { ...stores, offline }
  }
  const names = () => [...readPrepared().keys()]

  it('locks out a save and another removal until it ends', async () => {
    const { offline } = await saved()
    const removing = offline.remove([lectures[0], lectures[1]])
    offline.tick([lectures[0]], true)
    await offline.save(lectures)
    await offline.remove([lectures[2]])
    expect(offline.state()).toMatchObject({ removing: true, run: null })
    await removing
    expect(offline.state().removing).toBe(false)
    expect(names()).toEqual([textPath(lectures[2])])
  })

  it('does nothing while a run is on', async () => {
    const { offline } = await saved()
    offline.tick([lectures[0]], true)
    const done = offline.save(lectures)
    await offline.remove(lectures)
    expect(offline.state().removing).toBe(false)
    await done
    expect(names()).toHaveLength(3)
  })

  it('counts a failure and goes on, until a tick, a save or a new removal', async () => {
    const { offline, pdfStore } = await saved()
    const drop = pdfStore.delete
    let calls = 0
    pdfStore.delete = async (key) => {
      if (++calls === 2) throw new Error('locked')
      await drop(key)
    }
    await offline.remove(lectures)
    expect(offline.state()).toMatchObject({ removing: false, notRemoved: 1, changes: 6 })
    expect(names()).toEqual([textPath(lectures[1])])

    // L2 is still saved, so removing it can fail again.
    const fail = async () => {
      pdfStore.delete = () => Promise.reject(new Error('locked'))
      await offline.remove([lectures[1]])
      pdfStore.delete = drop
      expect(offline.state().notRemoved).toBe(1)
    }
    offline.tick([lectures[0]], true)
    expect(offline.state().notRemoved).toBe(0)
    await fail()
    const run = offline.save(lectures)
    expect(offline.state().notRemoved).toBe(0)
    await run
    await fail()
    await offline.remove([lectures[1]])
    expect(offline.state().notRemoved).toBe(0)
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
    prepared: new Map([[textPath(lecture('L1')), null]]),
    pdfKeys: new Set([key]),
    pdfPaths: new Set([pdfPath(lecture('L1'))]),
    textKeys: new Set([textPath(lecture('L1'))]),
    ...patch,
  })
  const tree = (one: LibraryLecture) => [{ name: 'Calc 1', lectures: [one], recitations: [] }]

  it('gives a prepared lecture with no PDF the saved copy version and no text version', () => {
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

  it('leaves a lecture that has a PDF, was only opened, has no copy or is another kind', () => {
    const one = lecture('L1', 4, { pdf: null })
    const listed = tree(lecture('L1', 4))
    expect(withSavedCopies(listed, copies())).toEqual(listed)
    expect(withSavedCopies(tree(one), copies({ prepared: new Map() }))).toEqual(tree(one))
    expect(withSavedCopies(tree(one), copies({ pdfKeys: new Set() }))).toEqual(tree(one))
    const recitation = tree(lecture('L1', 4, { pdf: null, kind: 'recitation' }))
    expect(withSavedCopies(recitation, copies())).toEqual(recitation)
  })
})
