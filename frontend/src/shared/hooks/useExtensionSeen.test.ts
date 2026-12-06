import { describe, expect, it } from 'vitest'
import { mergeSeen } from './useExtensionSeen'

describe('mergeSeen', () => {
  it('takes the first answer', () => {
    expect(mergeSeen(null, false)).toBe(false)
    expect(mergeSeen(null, true)).toBe(true)
    expect(mergeSeen(false, true)).toBe(true)
  })
  it('keeps seen when a slow read answers false after the event', () => {
    expect(mergeSeen(true, false)).toBe(true)
  })
})
