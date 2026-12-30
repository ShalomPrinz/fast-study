import { plural } from '@lingui/core/macro'
import { Trans, useLingui } from '@lingui/react/macro'
import type { SummaryPages, SummaryPrompt } from '@/types'
import Select from '@/shared/components/Select'
import CardHead from './CardHead'
import ChoiceTiles from './ChoiceTiles'
import { MAX_PAGES, moveEnd, pagesOf, PRESET_PAGES } from './promptEdits'
import type { Scope } from './promptStore'
import { promptStore } from './usePrompt'
import '@/styles/settings-form.css'
import './LengthField.css'

const PAGE_OPTIONS = Array.from({ length: MAX_PAGES }, (_, i) => {
  const n = String(i + 1)
  return { value: n, label: n }
})

// How long a summary is: three presets, or the user's own range of pages.
export default function LengthField({
  scope,
  length,
}: {
  scope: Scope
  length: SummaryPrompt['length']
}) {
  const { t } = useLingui()
  const own = typeof length !== 'string'
  const pages = pagesOf(length)
  const label = ({ min, max }: SummaryPages) =>
    min === max ? plural(min, { one: '# page', other: '# pages' }) : t`${min}–${max} pages`
  const save = (length: SummaryPrompt['length']) => promptStore.change(scope, { length })
  const end = (which: 'min' | 'max', name: string) => (
    <Select
      id={`summary-pages-${which}`}
      label={name}
      value={String(pages[which])}
      options={PAGE_OPTIONS}
      onChange={(v) => save(moveEnd(pages, which, Number(v)))}
    />
  )
  const fewest = end('min', t`Fewest pages`)
  const most = end('max', t`Most pages`)

  return (
    <section className="settings-section customize-card" id="customize-length">
      <CardHead
        id="customize-length-title"
        title={<Trans>Length</Trans>}
        hint={
          <Trans>
            Fewer pages are harder to read and understand. More pages take longer to read and may
            hold redundant content.
          </Trans>
        }
      />
      <ChoiceTiles
        name="summary-length"
        labelledBy="customize-length-title"
        value={own ? 'own' : length}
        tiles={[
          { value: 'short', name: t`Short`, note: label(PRESET_PAGES.short) },
          { value: 'normal', name: t`Normal`, note: label(PRESET_PAGES.normal) },
          { value: 'long', name: t`Long`, note: label(PRESET_PAGES.long) },
          { value: 'own', name: t`Other`, note: own ? label(pages) : t`You choose` },
        ]}
        // Another length starts from the preset it replaces.
        onChange={(value) => save(value === 'own' ? pages : value)}
      />
      {own && (
        <div className="length-range">
          <Trans>
            From {fewest} to {most} pages
          </Trans>
        </div>
      )}
    </section>
  )
}
