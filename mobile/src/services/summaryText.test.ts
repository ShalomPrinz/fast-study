import { describe, expect, it } from 'vitest'
import { GATEWAY_OFFLINE, GatewayError } from './gateway'
import type { LibraryLecture } from './library'
import { KEEP, type CopyStore } from './pdfCache'
import { createSummaryTexts } from './summaryText'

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

const lecture = (name: string, kind: LibraryLecture['kind'] = 'lecture'): LibraryLecture => ({
  course: 'Calc 1',
  name,
  kind,
  hasSummary: true,
  pdf: null,
  text: null,
  driveUrl: null,
})
const broken = async (): Promise<string> => {
  throw new GatewayError('gone', GATEWAY_OFFLINE)
}

describe('createSummaryTexts', () => {
  it('reads the newest text while online and answers from the saved one once it cannot', async () => {
    const texts = createSummaryTexts(memoryStore())
    await texts.get(lecture('L1'), async () => 'old')
    expect(await texts.get(lecture('L1'), async () => 'new')).toBe('new')
    expect(await texts.get(lecture('L1'), null)).toBe('new')
    expect(await texts.get(lecture('L1'), broken)).toBe('new')
  })

  it('keeps a recitation apart from the lecture of the same name', async () => {
    const texts = createSummaryTexts(memoryStore())
    await texts.get(lecture('L1'), async () => 'lecture')
    await expect(texts.get(lecture('L1', 'recitation'), null)).rejects.toMatchObject({
      code: GATEWAY_OFFLINE,
    })
  })

  it('never saves or hands out an empty text', async () => {
    const store = memoryStore()
    await expect(createSummaryTexts(store).get(lecture('L1'), async () => '')).rejects.toThrow()
    expect(store.map.size).toBe(0)
  })

  it('keeps at most KEEP texts, dropping the least recently read', async () => {
    const store = memoryStore()
    const texts = createSummaryTexts(store)
    for (let i = 0; i <= KEEP; i++) await texts.get(lecture(`L${i}`), async () => `${i}`)
    expect(store.map.size).toBe(KEEP)
    await expect(texts.get(lecture('L0'), null)).rejects.toThrow()
    expect(await texts.get(lecture('L1'), null)).toBe('1')
  })

  it('still answers when the store fails', async () => {
    const store = memoryStore()
    store.put = async () => Promise.reject(new Error('full'))
    expect(await createSummaryTexts(store).get(lecture('L1'), async () => 'text')).toBe('text')
  })
})
