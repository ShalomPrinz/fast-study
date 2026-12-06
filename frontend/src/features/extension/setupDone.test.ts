// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { SETUP_DONE_KEY, readSetupDone, saveSetupDone } from './setupDone'

describe('setupDone', () => {
  beforeEach(() => localStorage.clear())

  it('is not done until marked', () => {
    expect(readSetupDone()).toBe(false)
  })

  it('remembers the mark', () => {
    saveSetupDone(true)
    expect(readSetupDone()).toBe(true)
  })

  it('clears the mark', () => {
    saveSetupDone(true)
    saveSetupDone(false)
    expect(localStorage.getItem(SETUP_DONE_KEY)).toBeNull()
    expect(readSetupDone()).toBe(false)
  })

  it('reads any other stored value as not done', () => {
    localStorage.setItem(SETUP_DONE_KEY, 'yes')
    expect(readSetupDone()).toBe(false)
  })
})
