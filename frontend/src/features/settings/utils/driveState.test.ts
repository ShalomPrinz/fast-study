import { describe, it, expect } from 'vitest'
import { driveStateOf } from './driveState'

describe('driveStateOf', () => {
  it('is checking only before the first answer', () => {
    expect(driveStateOf(null, false)).toBe('unknown')
  })
  it('claims no state once a check failed', () => {
    expect(driveStateOf(null, true)).toBe('unavailable')
  })
  it('reads a status', () => {
    const base = { connected: true, consentNeeded: false, pending: false }
    expect(driveStateOf(base, false)).toBe('connected')
    expect(driveStateOf({ ...base, connected: false }, false)).toBe('disconnected')
    expect(driveStateOf({ ...base, pending: true }, false)).toBe('pending')
  })
})
