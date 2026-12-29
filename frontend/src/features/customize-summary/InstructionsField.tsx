import { Trans, useLingui } from '@lingui/react/macro'
import type { SummaryPrompt } from '@/types'
import CardHead from './CardHead'
import type { Scope, ScopeState } from './promptStore'
import { promptStore } from './usePrompt'
import '@/styles/settings-form.css'

const KEY = 'instructions'

// One free text for whatever the sections and the length do not say.
export default function InstructionsField({
  scope,
  state,
  settings,
}: {
  scope: Scope
  state: ScopeState
  settings: SummaryPrompt
}) {
  const { t } = useLingui()
  return (
    <section className="settings-section customize-card" id="customize-instructions">
      <CardHead
        id="customize-instructions-title"
        title={<Trans>More instructions</Trans>}
        back={
          scope !== null &&
          settings.changed.includes('instructions') && {
            label: t`Back to general`,
            onClick: () => promptStore.reset(scope, { instructions: null }, [KEY]),
          }
        }
      />
      <textarea
        className="settings-input customize-textarea"
        dir="auto"
        rows={4}
        aria-labelledby="customize-instructions-title"
        placeholder={t`For example: add an example to every definition, and keep terms in English`}
        value={state.typed[KEY]?.value ?? settings.instructions}
        onChange={(e) => promptStore.type(scope, KEY, e.target.value)}
        onFocus={() => promptStore.focus(scope, KEY)}
        onBlur={() => promptStore.blur(scope)}
      />
    </section>
  )
}
