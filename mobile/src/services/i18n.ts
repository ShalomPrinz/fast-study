import { i18n } from '@lingui/core'
import type { Messages } from '@lingui/core'

export const LOCALES = ['he', 'en'] as const
export type Locale = (typeof LOCALES)[number]

// Static map rather than a templated dynamic import, so the bundler can see both catalogs.
const CATALOGS: Record<Locale, () => Promise<{ messages: Messages }>> = {
  he: () => import('@/locales/he/messages.po'),
  en: () => import('@/locales/en/messages.po'),
}

// English only when the device says so; every other reader of this app is a Hebrew speaker.
export function resolveLocale(language: string | undefined): Locale {
  return language?.toLowerCase().startsWith('en') ? 'en' : 'he'
}

// Loads and activates the catalog; the `dir` write flips the whole UI.
export async function activateLocale(locale: Locale): Promise<void> {
  const { messages } = await CATALOGS[locale]()
  i18n.loadAndActivate({ locale, messages })
  document.documentElement.lang = locale
  document.documentElement.dir = locale === 'he' ? 'rtl' : 'ltr'
}
