import { describe, expect, it, vi } from 'vitest'
import type { LibraryLecture } from './library'
import { createPdfCache, KEEP, type PdfStore } from './pdfCache'

function memoryStore(): PdfStore & { map: Map<string, Blob> } {
  const map = new Map<string, Blob>()
  return {
    map,
    match: async (key) => map.get(key) ?? null,
    put: async (key, blob) => void map.set(key, blob),
    keys: async () => [...map.keys()],
    delete: async (key) => void map.delete(key),
  }
}

const lecture = (name: string, mtime: number, kind: LibraryLecture['kind'] = 'lecture') => ({
  course: 'Calc 1',
  name,
  kind,
  hasSummary: true,
  pdf: { size: 10, mtime },
  driveUrl: null,
})

const pdf = (text: string) => new Blob([text], { type: 'application/pdf' })

describe('createPdfCache', () => {
  it('fetches a PDF once and then answers from the phone', async () => {
    const store = memoryStore()
    const cache = createPdfCache(store)
    const fetch = vi.fn(async () => pdf('one'))
    await cache.get(lecture('L1', 1), fetch)
    const again = await cache.get(lecture('L1', 1), fetch)
    expect(await again.text()).toBe('one')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('fetches a changed PDF and drops only that lecture’s older copy', async () => {
    const store = memoryStore()
    const cache = createPdfCache(store)
    await cache.get(lecture('L1', 1), async () => pdf('old'))
    await cache.get(lecture('L10', 1), async () => pdf('other'))
    await cache.get(lecture('L1', 1, 'recitation'), async () => pdf('recitation'))
    const fresh = await cache.get(lecture('L1', 2), async () => pdf('new'))
    expect(await fresh.text()).toBe('new')
    expect([...store.map.keys()].sort()).toEqual([
      '/database/courses/Calc%201/lectures/L1/files/summary.pdf?kind=recitation&v=10-1',
      '/database/courses/Calc%201/lectures/L1/files/summary.pdf?v=10-2',
      '/database/courses/Calc%201/lectures/L10/files/summary.pdf?v=10-1',
    ])
  })

  it('keeps at most KEEP copies, dropping the least recently opened', async () => {
    const store = memoryStore()
    const cache = createPdfCache(store)
    for (let i = 0; i < KEEP; i++) await cache.get(lecture(`L${i}`, 1), async () => pdf(`${i}`))
    // Opening L0 again, from the phone, makes L1 the least recently opened.
    const fetch = vi.fn(async () => pdf('again'))
    await cache.get(lecture('L0', 1), fetch)
    await cache.get(lecture(`L${KEEP}`, 1), async () => pdf('new'))
    const has = (name: string) =>
      [...store.map.keys()].some((k) => k.includes(`/lectures/${name}/`))
    expect(fetch).not.toHaveBeenCalled()
    expect(store.map.size).toBe(KEEP)
    expect([has('L0'), has('L1'), has(`L${KEEP}`)]).toEqual([true, false, true])
  })

  it('still answers when the store fails', async () => {
    const broken: PdfStore = {
      match: () => Promise.reject(new Error('closed')),
      put: () => Promise.reject(new Error('full')),
      keys: async () => [],
      delete: async () => {},
    }
    const blob = await createPdfCache(broken).get(lecture('L1', 1), async () => pdf('one'))
    expect(await blob.text()).toBe('one')
  })

  it('passes a failed fetch on', async () => {
    const cache = createPdfCache(memoryStore())
    await expect(
      cache.get(lecture('L1', 1), () => Promise.reject(new Error('offline'))),
    ).rejects.toThrow('offline')
  })
})
