import { afterEach, describe, it, expect, vi } from 'vitest'
import { MEDIA_HIDDEN_KEY, readMediaFilter, storedMediaFilter, storedScope } from './scope'

describe('storedScope', () => {
  it('defaults to New when nothing usable is stored', () => {
    expect(storedScope(null)).toBe('new')
    expect(storedScope('garbage')).toBe('new')
  })

  it('keeps an explicit All', () => {
    expect(storedScope('all')).toBe('all')
    expect(storedScope('new')).toBe('new')
  })
})

describe('storedMediaFilter', () => {
  it('turns every media on when nothing usable is stored', () => {
    expect([...storedMediaFilter(null)]).toHaveLength(5)
    expect([...storedMediaFilter('garbage')]).toHaveLength(5)
    expect([...storedMediaFilter('"video"')]).toHaveLength(5)
  })

  it('reads the stored list as hidden media, so an unlisted one shows, dropping unknown names', () => {
    expect([...storedMediaFilter('["video","audio","assignment","unknown","bogus"]')]).toEqual([
      'material',
    ])
    expect([...storedMediaFilter('[]')]).toHaveLength(5)
    expect([...storedMediaFilter('["video","audio","material","assignment","unknown"]')]).toEqual(
      [],
    )
  })
})

describe('readMediaFilter migration', () => {
  const OLD = 'fastStudyDownloadsMediaFilter'
  function stub(store: Record<string, string>) {
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store[k] ?? null,
      setItem: (k: string, v: string) => void (store[k] = v),
      removeItem: (k: string) => void delete store[k],
    })
    return store
  }
  afterEach(() => vi.unstubAllGlobals())

  it('turns the old selection into a hidden list, showing audio', () => {
    const store = stub({ [OLD]: '["video"]' })
    expect([...readMediaFilter()].sort()).toEqual(['audio', 'video'])
    expect(JSON.parse(store[MEDIA_HIDDEN_KEY])).toEqual(['material', 'assignment', 'unknown'])
    expect(store[OLD]).toBeUndefined()
  })

  it('prefers the new key over the old one', () => {
    const store = stub({ [MEDIA_HIDDEN_KEY]: '[]', [OLD]: '["video"]' })
    expect(readMediaFilter().size).toBe(5)
    expect(store[OLD]).toBe('["video"]')
  })

  it('shows everything for an unreadable old value', () => {
    stub({ [OLD]: 'garbage' })
    expect(readMediaFilter().size).toBe(5)
  })
})
