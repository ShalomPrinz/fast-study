import { Trans, useLingui } from '@lingui/react/macro'
import type { SummaryPrompt } from '@/types'
import Icon from '@/shared/components/Icon'
import { useRowMove } from '@/shared/hooks/useRowMove'
import CardHead from '@/features/customize-summary/CardHead'
import SectionRow from './SectionRow'
import { NEW, type SectionRow as Row } from '@/features/customize-summary/promptEdits'
import type { Scope } from '@/features/customize-summary/promptStore'
import { promptStore } from '@/features/customize-summary/usePrompt'
import '@/styles/button.css'
import '@/styles/settings-form.css'
import './SectionList.css'

// The summary's sections in their order, one open at a time, and the user's own added at the end.
export default function SectionList({
  scope,
  settings,
  rows,
  open,
  onOpen,
}: {
  scope: Scope
  settings: SummaryPrompt
  rows: Row[]
  // The key of the row whose text is open.
  open: string | null
  onOpen: (key: string | null) => void
}) {
  const { t } = useLingui()
  const ids = settings.sections.map((s) => s.id)
  const { list, move } = useRowMove<HTMLUListElement>(ids, (order) =>
    promptStore.change(scope, { order }),
  )

  function add() {
    const key = promptStore.addDraft(scope)
    onOpen(key)
    // Already there and open: its title box takes the focus by hand, a fresh one on mount.
    document.getElementById(`section-title-${key}`)?.focus()
  }

  return (
    <section
      className="settings-section customize-card section-card"
      id="customize-sections"
      aria-labelledby="customize-sections-title"
    >
      <CardHead
        id="customize-sections-title"
        title={<Trans>Sections</Trans>}
        back={
          scope !== null &&
          settings.changed.includes('order') && {
            label: t`Back to the general order`,
            onClick: () => promptStore.change(scope, { order: null }),
          }
        }
      />
      <ul className="section-list" ref={list}>
        {rows.map((row, i) => (
          <SectionRow
            key={row.key}
            scope={scope}
            row={row}
            open={open === row.key}
            onOpen={(on) => onOpen(on ? row.key : null)}
            place={
              row.id === NEW ? null : { index: i, count: ids.length, move: (step) => move(i, step) }
            }
          />
        ))}
      </ul>
      <div>
        <button type="button" className="btn btn--ghost section-add" onClick={add}>
          <Icon icon="plus" />
          <Trans>Add section</Trans>
        </button>
      </div>
    </section>
  )
}
