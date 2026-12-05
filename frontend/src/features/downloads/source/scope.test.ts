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
    expect([...storedMediaFilter(null)]).toHaveLength(4)
    expect([...storedMediaFilter('garbage')]).toHaveLength(4)
    expect([...storedMediaFilter('"video"')]).toHaveLength(4)
  })

  it('keeps a stored choice, empty included, dropping unknown names', () => {
    expect([...storedMediaFilter('["material","bogus"]')]).toEqual(['material'])
    expect([...storedMediaFilter('[]')]).toEqual([])
  })
})
