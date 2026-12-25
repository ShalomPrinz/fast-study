import { i18n } from '@lingui/core'
import type { Messages } from '@lingui/core'

export const LOCALES = ['he', 'en'] as const
export type Locale = (typeof LOCALES)[number]

// Static map rather than a templated dynamic import, so the bundler can see both catalogs.
const CATALOGS: Record<Locale, () => Promise<{ messages: Messages }>> = {
  he: () => import('@/locales/he/messages.po'),
  en: () => import('@/locales/en/messages.po'),
}

const KEY = 'locale'

// The user's pick, else English only when the device says so; every other reader of this app is a Hebrew speaker.
export function resolveLocale(picked: string | null, language: string | undefined): Locale {
  if (picked === 'he' || picked === 'en') return picked
  return language?.toLowerCase().startsWith('en') ? 'en' : 'he'
}

export function initialLocale(): Locale {
  let picked: string | null = null
  try {
    picked = localStorage.getItem(KEY)
  } catch {
    // no storage: the device decides
  }
  return resolveLocale(picked, navigator.language)
}

// A pick from Settings. Only a pick is stored, so until there is one the app follows the device.
export async function chooseLocale(locale: Locale): Promise<void> {
  // Stored before the catalog loads, so of two quick picks the last one is kept.
  try {
    localStorage.setItem(KEY, locale)
  } catch {
    // a closed store only costs the pick at the next launch
  }
  await activateLocale(locale)
}

let wanted: Locale | null = null

// Loads and activates the catalog; the `dir` write flips the whole UI.
export async function activateLocale(locale: Locale): Promise<void> {
  wanted = locale
  const { messages } = await CATALOGS[locale]()
  // Another was asked for while this one loaded.
  if (wanted !== locale) return
  i18n.loadAndActivate({ locale, messages })
  document.documentElement.lang = locale
  document.documentElement.dir = locale === 'he' ? 'rtl' : 'ltr'
}
