import { describe, expect, it } from 'vitest'
import { claimStart } from './startGuard'

describe('claimStart', () => {
  it('refuses a second claim on the same lecture until released', () => {
    const held = new Set<string>()
    expect(claimStart(held, 'A/L1/')).toBe(true)
    expect(claimStart(held, 'A/L1/')).toBe(false)
    held.delete('A/L1/')
    expect(claimStart(held, 'A/L1/')).toBe(true)
  })

  it('lets another lecture start while the first is in flight', () => {
    const held = new Set<string>()
    claimStart(held, 'A/L1/')
    expect(claimStart(held, 'A/L2/')).toBe(true)
  })
})
