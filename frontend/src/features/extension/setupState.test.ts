import { describe, expect, it } from 'vitest'
import { guideOpen, setupState } from './setupState'

describe('setupState', () => {
  it('reads the server answer, null being still checking', () => {
    expect(setupState(null)).toBe('checking')
    expect(setupState(false)).toBe('needed')
    expect(setupState(true)).toBe('connected')
  })
})

describe('guideOpen', () => {
  it('is open when needed, closed while checking, and the toggle decides once connected', () => {
    expect(guideOpen('needed', false)).toBe(true)
    expect(guideOpen('checking', true)).toBe(false)
    expect(guideOpen('connected', false)).toBe(false)
    expect(guideOpen('connected', true)).toBe(true)
  })
})
