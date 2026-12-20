import { describe, it, expect } from 'vitest'
import { storedMediaFilter, storedScope } from './scope'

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
