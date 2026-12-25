import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GATEWAY_OFFLINE, GatewayError } from './gateway'
import { textPath, type LibraryLecture } from './library'
import type { CopyStore } from './pdfCache'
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

const version = { size: 5, mtime: 1 }
const lecture = (name: string, kind: LibraryLecture['kind'] = 'lecture'): LibraryLecture => ({
  course: 'Calc 1',
  name,
  kind,
  hasSummary: true,
  pdf: null,
  text: version,
  driveUrl: null,
})

describe('createSummaryTexts', () => {
  it('answers from the phone once the text is saved, and only then', async () => {
    const store = memoryStore()
    const texts = createSummaryTexts(store)
    const fetch = vi.fn(async () => 'text')
    expect(await texts.get(lecture('L1'), async () => 'unsaved')).toBe('unsaved')
    expect(store.map.size).toBe(0)
    await texts.save(lecture('L1'), fetch)
    await texts.save(lecture('L1'), fetch)
    expect(await texts.get(lecture('L1'), fetch)).toBe('text')
    expect(await texts.get(lecture('L1'), null)).toBe('text')
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(readTextVersions().get(textPath(lecture('L1')))).toEqual(version)
  })

  it('keeps a recitation apart from the lecture of the same name', async () => {
    const texts = createSummaryTexts(memoryStore())
    await texts.save(lecture('L1'), async () => 'lecture')
    await expect(texts.get(lecture('L1', 'recitation'), null)).rejects.toMatchObject({
      code: GATEWAY_OFFLINE,
    })
  })

  it('never saves or hands out an empty text', async () => {
    const store = memoryStore()
    const texts = createSummaryTexts(store)
    await expect(texts.get(lecture('L1'), async () => '')).rejects.toThrow()
    await expect(texts.save(lecture('L1'), async () => '')).rejects.toThrow()
    expect(store.map.size).toBe(0)
  })

  it('saves a text whose version cannot be recorded', async () => {
    vi.stubGlobal('localStorage', undefined)
    const texts = createSummaryTexts(memoryStore())
    await texts.save(lecture('L1'), async () => 'text')
    expect(await texts.get(lecture('L1'), null)).toBe('text')
  })

  it('reads a missing or corrupt version record as empty', () => {
    for (const stored of ['{', '[1]', 'null', '{"/other":null}']) {
      local.set('preparedLectures', stored)
      expect(readTextVersions().size).toBe(0)
    }
  })
})

describe('save over a copy of unknown version', () => {
  // A copy with no recorded version, as an older app left it.
  const unknown = () => {
    const store = memoryStore()
    store.map.set(textPath(lecture('L1')), new Blob(['old']))
    return { store, texts: createSummaryTexts(store) }
  }

  it('reads a text of unknown version once and records it', async () => {
    const { texts } = unknown()
    const fetch = vi.fn(async () => 'new')
    await texts.save(lecture('L1'), fetch)
    await texts.save(lecture('L1'), fetch)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(await texts.get(lecture('L1'), null)).toBe('new')
  })

  it('leaves the copy when the read fails', async () => {
    const { texts } = unknown()
    const fail = () => Promise.reject(new GatewayError('gone', GATEWAY_OFFLINE))
    await expect(texts.save(lecture('L1'), fail)).rejects.toThrow()
    expect(await texts.get(lecture('L1'), null)).toBe('old')
  })

  it('gives way to a download that came while it read', async () => {
    const downloaded = unknown()
    await downloaded.texts.save(lecture('L1'), async () => {
      await downloaded.texts.keep(lecture('L1'), 'downloaded', { size: 9, mtime: 9 })
      return 'late'
    })
    expect(await downloaded.texts.get(lecture('L1'), null)).toBe('downloaded')
  })
})
