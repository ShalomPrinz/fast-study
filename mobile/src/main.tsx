import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { i18n } from '@lingui/core'
import { I18nProvider } from '@lingui/react'
import './styles/tokens.css'
import App from './App'
import ErrorBoundary from '@/screens/ErrorBoundary'
import { activateLocale, resolveLocale } from '@/services/i18n'

// Awaited so no frame paints untranslated; English is the fallback if the Hebrew catalog fails.
try {
  await activateLocale(resolveLocale(navigator.language))
} catch {
  await activateLocale('en').catch(() => {})
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <I18nProvider i18n={i18n}>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </I18nProvider>
  </StrictMode>,
)
