// @vitest-environment jsdom
// The only test in the suite needing a DOM: `activateLocale` writes to <html>, and the direction
// flip is the single point where a wrong locale breaks the whole layout rather than one string.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { activateLocale, chooseLocale, initialLocale, resolveLocale } from './i18n'

beforeEach(() => {
  localStorage.clear()
})

// Only `locale` is read when resolving the initial language, so the rest of the bridge is irrelevant.
function setBridgeLocale(locale: string): void {
  window.faststudy = { locale } as unknown as Window['faststudy']
}

describe('activateLocale', () => {
  it('points the document at the active locale and its direction', async () => {
    await activateLocale('he')
    expect(document.documentElement.lang).toBe('he')
    expect(document.documentElement.dir).toBe('rtl')

    await activateLocale('en')
    expect(document.documentElement.lang).toBe('en')
    expect(document.documentElement.dir).toBe('ltr')
  })
})

// The language is a per-browser preference and reaches no service, so `localStorage` is the only
// thing standing between a pick and the next boot.
describe('the stored language', () => {
  it('is what a pick leaves behind, and what the next boot reads', async () => {
    await chooseLocale('en')

    expect(localStorage.getItem('fast-study:locale')).toBe('en')
    expect(initialLocale()).toBe('en')
  })

  it('falls back to the browser once the profile has no pick', () => {
    expect(initialLocale()).toBe(resolveLocale(null, navigator.language))
  })
})

// The packaged app takes its language from the OS, which reaches the renderer as `app.getPreferredSystemLanguages()[0]`
// on the preload bridge. jsdom's `navigator.language` is `en-US`, so a Hebrew bridge locale
// resolving to `he` is the whole proof that the bridge outranks the browser.
describe('the OS locale off the bridge', () => {
  afterEach(() => {
    delete window.faststudy
  })

  it('decides the language when the profile has no pick', () => {
    setBridgeLocale('he-IL')
    expect(initialLocale()).toBe('he')

    setBridgeLocale('en-GB')
    expect(initialLocale()).toBe('en')
  })

  // The bridge locale can be `''` when it cannot determine one, and `resolveLocale`
  // reads an empty language as Hebrew — so an unanswered bridge has to fall through to the browser.
  it('falls through to the browser when the OS reports no locale', () => {
    setBridgeLocale('')
    expect(initialLocale()).toBe('en')
  })

  it('still loses to a stored pick', async () => {
    setBridgeLocale('he-IL')
    await chooseLocale('en')

    expect(initialLocale()).toBe('en')
  })
})

// Paired phones read the desktop's language from the gateway, so every activation, the boot one
// included, reaches it; without the bridge (browser dev) activating still works.
describe('the phone gateway language', () => {
  afterEach(() => {
    delete window.faststudy
  })

  it('is sent on every activation', async () => {
    const setLanguage = vi.fn()
    window.faststudy = { phones: { setLanguage } } as unknown as Window['faststudy']
    await activateLocale('he')
    await chooseLocale('en')
    expect(setLanguage.mock.calls).toEqual([['he'], ['en']])
  })

  it('is skipped without the gateway', async () => {
    await expect(activateLocale('en')).resolves.toBeUndefined()
  })
})
