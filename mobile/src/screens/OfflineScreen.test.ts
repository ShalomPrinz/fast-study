import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { i18n } from '@lingui/core'
import { I18nProvider } from '@lingui/react'
import { describe, expect, it } from 'vitest'
import { messages } from '@/locales/en/messages.po'
import OfflineScreen from './OfflineScreen'

i18n.loadAndActivate({ locale: 'en', messages })

const render = (noWifi: boolean) =>
  renderToStaticMarkup(
    createElement(
      I18nProvider,
      { i18n },
      createElement(OfflineScreen, { noWifi, onRetry: () => {}, onPairAgain: () => {} }),
    ),
  )

describe('the offline screen without Wi-Fi', () => {
  // A hotspot turned on from the shade sends no event, so the tap is the way out.
  it('offers Try again under its one line, and no Pair again', () => {
    const html = render(true)
    expect(html).toContain('You need Wi-Fi')
    expect(html).toMatch(/<button[^>]*>Try again<\/button>/)
    expect(html).not.toContain('Pair again')
  })
})
