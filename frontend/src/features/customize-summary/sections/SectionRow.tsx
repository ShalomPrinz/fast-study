import { useEffect, useRef, type FocusEvent, type MouseEvent } from 'react'
import { useLingui } from '@lingui/react/macro'
import Icon from '@/shared/components/Icon'
import MoveButtons from '@/shared/components/MoveButtons'
import type { Step } from '@/shared/utils/rowOrder'
import { ChangedChip } from '@/features/customize-summary/CardHead'
import SectionEdit from './SectionEdit'
import { NEW, type SectionRow as Row } from '@/features/customize-summary/promptEdits'
import type { Scope } from '@/features/customize-summary/promptStore'
import { promptStore } from '@/features/customize-summary/usePrompt'
import './SectionRow.css'

interface Props {
  scope: Scope
  row: Row
  open: boolean
  onOpen: (open: boolean) => void
  // Its place among the sections; null while it is new, which has none yet.
  place: { index: number; count: number; move: (step: Step) => void } | null
}

// One section: its switch and title and, once opened, everything there is to change about it.
export default function SectionRow({ scope, row, open, onOpen, place }: Props) {
  const { t } = useLingui()
  const { id, key, kind } = row
  const isNew = kind === NEW
  const name = row.title.trim() || t`New section`
  const leave = useLeaveBlank(scope, isNew && !row.title.trim() && !row.text.trim())
  const note =
    kind === 'topics'
      ? t`Always in the summary`
      : kind === 'builtin'
        ? null
        : scope !== null && (isNew || row.deletable)
          ? t`Your section, in this course only`
          : t`Your section`

  // The whole line opens the row, and the button in it is there for the keyboard: its click arrives here too.
  function onLine(e: MouseEvent) {
    if (!(e.target as Element).closest('.section-switch, .row-btn')) onOpen(!open)
  }

  return (
    <li
      className={`section-row${open ? ' section-row--open' : ''}${row.on ? '' : ' section-row--off'}`}
      data-row={key}
      data-section={id}
      data-kind={kind}
      onBlur={leave}
    >
      <div className="section-row-line" onClick={onLine}>
        {kind === 'topics' || isNew ? (
          <span className="section-switch-slot" />
        ) : (
          <label className="section-switch">
            <input
              type="checkbox"
              role="switch"
              checked={row.on}
              aria-label={name}
              onChange={(e) =>
                promptStore.change(scope, { sections: { [id]: { on: e.target.checked } } })
              }
            />
            <span className="section-switch-track" />
          </label>
        )}
        <button
          type="button"
          className="section-row-open"
          aria-expanded={open}
          aria-controls={`section-edit-${key}`}
        >
          <span className="section-row-text">
            <span className="section-row-title" dir="auto">
              {name}
            </span>
            {note && <span className="section-row-note">{note}</span>}
          </span>
          {scope !== null && row.changed.length > 0 && <ChangedChip />}
        </button>
        {place && (
          <MoveButtons name="section" index={place.index} count={place.count} onMove={place.move} />
        )}
        <span className="section-row-chevron" aria-hidden="true">
          <Icon icon="chevron-down" />
        </span>
      </div>
      {open && <SectionEdit scope={scope} row={row} onClose={() => onOpen(false)} />}
    </li>
  )
}

// Drops a new section left with nothing typed. When a press took the focus away, only once it is released: the
// row going away under the pointer would move what is being pressed.
function useLeaveBlank(scope: Scope, blank: boolean) {
  const pressed = useRef(false)
  const blankNow = useRef(blank)
  blankNow.current = blank
  useEffect(() => {
    const down = () => void (pressed.current = true)
    const up = () => void (pressed.current = false)
    window.addEventListener('pointerdown', down, true)
    window.addEventListener('pointerup', up, true)
    window.addEventListener('pointercancel', up, true)
    return () => {
      window.removeEventListener('pointerdown', down, true)
      window.removeEventListener('pointerup', up, true)
      window.removeEventListener('pointercancel', up, true)
    }
  }, [])

  return (e: FocusEvent<HTMLLIElement>) => {
    const row = e.currentTarget
    // Switching to another window blurs too, and leaves nothing.
    if (!blank || row.contains(e.relatedTarget) || !document.hasFocus()) return
    const drop = () =>
      setTimeout(() => {
        if (blankNow.current && !row.contains(document.activeElement)) promptStore.dropDraft(scope)
      })
    if (pressed.current) window.addEventListener('pointerup', drop, { once: true })
    else drop()
  }
}
