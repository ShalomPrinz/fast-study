import { useLayoutEffect, useRef, useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { SummaryPrompt } from '@/types'
import Icon from '@/shared/components/Icon'
import CardHead from '@/features/customize-summary/CardHead'
import SectionRow from './SectionRow'
import { movedOrder, NEW, sectionRows } from '@/features/customize-summary/promptEdits'
import type { Scope, ScopeState } from '@/features/customize-summary/promptStore'
import { builtinName, builtinText } from './builtinSections'
import { promptStore } from '@/features/customize-summary/usePrompt'
import '@/styles/button.css'
import '@/styles/settings-form.css'
import './SectionList.css'

// The summary's sections in their order, one open at a time, and the user's own added at the end.
export default function SectionList({
  scope,
  state,
  settings,
}: {
  scope: Scope
  state: ScopeState
  settings: SummaryPrompt
}) {
  const { t } = useLingui()
  // A new section left before its title was stored is still here on return, open.
  const [open, setOpen] = useState<string | null>(state.draft?.key ?? null)
  const list = useRef<HTMLUListElement>(null)
  // A moved row can lose the focus with its place in the document; its button takes it back.
  const moved = useRef<{ key: string; by: -1 | 1 } | null>(null)
  const rows = sectionRows(settings, state.typed, state.draft, state.rowKeys, {
    name: builtinName,
    text: builtinText,
  })
  const ids = settings.sections.map((s) => s.id)

  useLayoutEffect(() => {
    if (!moved.current) return
    const { key, by } = moved.current
    moved.current = null
    const row = list.current?.querySelector(`[data-row="${key}"]`)
    const buttons = row?.querySelectorAll<HTMLButtonElement>('.section-move')
    const same = buttons?.[by < 0 ? 0 : 1]
    ;(same?.disabled ? buttons?.[by < 0 ? 1 : 0] : same)?.focus({ preventScroll: true })
    row?.scrollIntoView({ block: 'nearest' })
  })

  function move(id: string, key: string, by: -1 | 1) {
    moved.current = { key, by }
    promptStore.change(scope, { order: movedOrder(ids, id, by) })
  }

  function add() {
    const key = promptStore.addDraft(scope)
    setOpen(key)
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
            onOpen={(on) => setOpen(on ? row.key : null)}
            move={
              row.id === NEW
                ? null
                : {
                    first: i === 0,
                    last: i === ids.length - 1,
                    by: (step) => move(row.id, row.key, step),
                  }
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
