import { Trans, useLingui } from '@lingui/react/macro'
import type { SummaryPrompt } from '@/types'
import CardHead from './CardHead'
import { FIRST_PAGES, MAX_PAGES, parsePages } from './promptEdits'
import type { Scope, ScopeState } from './promptStore'
import { promptStore } from './usePrompt'
import '@/styles/settings-form.css'
import './LengthField.css'

const KEY = 'pages'

// How long a summary is: three ranges, or the user's own ceiling in pages.
export default function LengthField({
  scope,
  state,
  settings,
}: {
  scope: Scope
  state: ScopeState
  settings: SummaryPrompt
}) {
  const { t } = useLingui()
  const { length } = settings
  const own = typeof length === 'number'
  const choices = [
    { value: 'short', name: t`Short`, pages: t`1–2 pages` },
    { value: 'normal', name: t`Normal`, pages: t`2–4 pages` },
    { value: 'long', name: t`Long`, pages: t`4–7 pages` },
    { value: 'own', name: t`Other`, pages: t`You choose` },
  ] as const
  const pages = state.typed[KEY]?.value ?? String(length)
  const invalid = own && parsePages(pages) === null
  const choose = (value: (typeof choices)[number]['value']) =>
    promptStore.reset(scope, { length: value === 'own' ? FIRST_PAGES : value }, [KEY])

  return (
    <section className="settings-section customize-card" id="customize-length">
      <CardHead
        id="customize-length-title"
        title={<Trans>Length</Trans>}
        back={
          scope !== null &&
          settings.changed.includes('length') && {
            label: t`Back to general`,
            onClick: () => promptStore.reset(scope, { length: null }, [KEY]),
          }
        }
      />
      <div className="length-choices" role="radiogroup" aria-labelledby="customize-length-title">
        {choices.map(({ value, name, pages }) => (
          <label key={value} className="length-choice">
            <input
              type="radio"
              name="summary-length"
              value={value}
              checked={value === (own ? 'own' : length)}
              onChange={() => choose(value)}
            />
            <span className="length-choice-name">{name}</span>
            <span className="length-choice-pages">{pages}</span>
          </label>
        ))}
      </div>
      {own && (
        <div className="settings-field">
          <div className="length-own">
            <Trans>
              Up to{' '}
              <input
                type="number"
                inputMode="numeric"
                id="summary-pages"
                className={`settings-input length-own-input${invalid ? ' settings-input--invalid' : ''}`}
                aria-label={t`Number of pages`}
                aria-invalid={invalid}
                aria-describedby={invalid ? 'summary-pages-problem' : undefined}
                min={1}
                max={MAX_PAGES}
                step={1}
                value={pages}
                onChange={(e) => promptStore.type(scope, KEY, e.target.value)}
                onFocus={() => promptStore.focus(scope, KEY)}
                onBlur={() => promptStore.blur(scope)}
              />{' '}
              pages
            </Trans>
          </div>
          {invalid && (
            <span
              className="settings-status settings-status--danger"
              id="summary-pages-problem"
              role="alert"
            >
              {t`Not saved. Enter a whole number from 1 to ${MAX_PAGES}.`}
            </span>
          )}
        </div>
      )}
    </section>
  )
}
