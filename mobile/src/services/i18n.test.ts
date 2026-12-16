import { describe, expect, it } from 'vitest'
import { resolveLocale } from './i18n'

describe('resolveLocale', () => {
  it('picks English only for an English device language', () => {
    expect(resolveLocale('en-US')).toBe('en')
    expect(resolveLocale('he-IL')).toBe('he')
    expect(resolveLocale('fr')).toBe('he')
    expect(resolveLocale(undefined)).toBe('he')
  })
})
