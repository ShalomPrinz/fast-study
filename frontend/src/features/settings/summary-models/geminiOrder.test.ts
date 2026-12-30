import { describe, it, expect } from 'vitest'
import { removeModel, sameList } from './geminiOrder'

describe('removeModel', () => {
  it('removes one row but refuses to empty the list', () => {
    expect(removeModel(['a', 'b'], 'a')).toEqual(['b'])
    expect(removeModel(['a'], 'a')).toBeNull()
  })
})

describe('sameList', () => {
  it('compares order too', () => {
    expect(sameList(['a', 'b'], ['a', 'b'])).toBe(true)
    expect(sameList(['a', 'b'], ['b', 'a'])).toBe(false)
  })
})
