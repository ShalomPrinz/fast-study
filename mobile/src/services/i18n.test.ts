import { i18n } from '@lingui/core'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { chooseLocale, initialLocale, resolveLocale } from './i18n'

describe('resolveLocale', () => {
  it('picks English only for an English device language', () => {
    expect(resolveLocale(null, 'en-US')).toBe('en')
    expect(resolveLocale(null, 'he-IL')).toBe('he')
    expect(resolveLocale(null, 'fr')).toBe('he')
    expect(resolveLocale(null, undefined)).toBe('he')
  })

  it("puts the user's pick before the device, and ignores one it does not know", () => {
    expect(resolveLocale('he', 'en-US')).toBe('he')
    expect(resolveLocale('en', 'he-IL')).toBe('en')
    expect(resolveLocale('fr', 'en-US')).toBe('en')
  })
})

describe('chooseLocale', () => {
  const local = new Map<string, string>()
  const documentElement = { lang: '', dir: '' }

  beforeEach(() => {
    local.clear()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => local.get(key) ?? null,
      setItem: (key: string, value: string) => void local.set(key, value),
    })
    vi.stubGlobal('navigator', { language: 'he-IL' })
    vi.stubGlobal('document', { documentElement })
  })

  it('follows the device until a pick, which applies at once and holds at the next launch', async () => {
    expect(initialLocale()).toBe('he')
    await chooseLocale('en')
    expect(i18n.locale).toBe('en')
    expect(documentElement).toEqual({ lang: 'en', dir: 'ltr' })
    expect(initialLocale()).toBe('en')
  })

  it('ends on the last of two quick picks', async () => {
    await Promise.all([chooseLocale('en'), chooseLocale('he')])
    expect(i18n.locale).toBe('he')
    expect(documentElement.dir).toBe('rtl')
    expect(initialLocale()).toBe('he')
  })
})
