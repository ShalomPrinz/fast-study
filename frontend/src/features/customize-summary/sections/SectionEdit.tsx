import { useState, type KeyboardEvent } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import ConfirmModal from '@/shared/components/ConfirmModal'
import Icon from '@/shared/components/Icon'
import ServiceError from '@/shared/components/ServiceError'
import Tooltip from '@/shared/components/Tooltip'
import {
  MAX_TITLE,
  NEW,
  resetPatch,
  type SectionRow,
} from '@/features/customize-summary/promptEdits'
import type { Scope } from '@/features/customize-summary/promptStore'
import { promptStore } from '@/features/customize-summary/usePrompt'
import '@/styles/button.css'
import '@/styles/settings-form.css'
import './SectionEdit.css'

export interface SectionMove {
  first: boolean
  last: boolean
  by: (step: -1 | 1) => void
}

interface Props {
  scope: Scope
  row: SectionRow
  onClose: () => void
  // Null while the section is new, which has no place in the order yet.
  move: SectionMove | null
}

// The open part of a section's row: its title (the user's own only), what to write in it, and its actions.
export default function SectionEdit({ scope, row, onClose, move }: Props) {
  const { t } = useLingui()
  const [confirming, setConfirming] = useState(false)
  const { id, key, kind, title, text, changed, titleProblem } = row
  const isNew = kind === NEW
  const own = isNew || kind === 'own'
  const titleKey = `title:${id}`
  const textKey = `text:${id}`
  const isolated = `\u2068${title.trim()}\u2069`

  function onTitleKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
    e.preventDefault()
    // Leaving the box is what stores the title.
    document.getElementById(`section-text-${key}`)?.focus()
  }

  function remove() {
    setConfirming(false)
    onClose()
    if (isNew) promptStore.dropDraft(scope)
    else promptStore.remove(scope, id)
  }

  return (
    <div className="section-edit" id={`section-edit-${key}`}>
      {own && (
        <div className="settings-field">
          <label className="section-edit-label" htmlFor={`section-title-${key}`}>
            <Trans>Title</Trans>
          </label>
          <input
            type="text"
            id={`section-title-${key}`}
            className={`settings-input section-title-input${titleProblem ? ' settings-input--invalid' : ''}`}
            dir="auto"
            maxLength={MAX_TITLE}
            autoFocus={isNew && !title}
            placeholder={t`For example: Key terms`}
            aria-invalid={!!titleProblem}
            aria-describedby={`section-title-problem-${key}`}
            value={title}
            onChange={(e) => promptStore.type(scope, titleKey, e.target.value)}
            onKeyDown={onTitleKey}
            onFocus={() => promptStore.focus(scope, titleKey)}
            onBlur={(e) => {
              // A title on its way out is not worth storing first.
              if (!e.relatedTarget?.closest('.section-delete')) promptStore.blur(scope)
            }}
          />
          {/* Always there, so a refusal moves nothing under the pointer. */}
          <span
            className="settings-status settings-status--danger section-title-problem"
            id={`section-title-problem-${key}`}
            role="alert"
          >
            {titleProblem === 'blank' ? (
              <Trans>Not saved. A section needs a title.</Trans>
            ) : (
              titleProblem && <ServiceError failure={titleProblem} />
            )}
          </span>
        </div>
      )}
      <div className="settings-field">
        <label className="section-edit-label" htmlFor={`section-text-${key}`}>
          <Trans>What to write in this section</Trans>
        </label>
        <textarea
          id={`section-text-${key}`}
          className="settings-input customize-textarea section-text-input"
          dir="auto"
          rows={3}
          placeholder={t`Describe the content you expect here`}
          value={text}
          onChange={(e) => promptStore.type(scope, textKey, e.target.value)}
          onFocus={() => promptStore.focus(scope, textKey)}
          onBlur={() => promptStore.blur(scope)}
        />
      </div>
      <div className="section-actions">
        {move && (
          <>
            <Tooltip content={move.first ? t`This section is already first` : undefined}>
              <button
                type="button"
                className="btn btn--ghost section-move section-move--up"
                disabled={move.first}
                onClick={() => move.by(-1)}
              >
                <Icon icon="chevron-down" />
                <Trans>Move up</Trans>
              </button>
            </Tooltip>
            <Tooltip content={move.last ? t`This section is already last` : undefined}>
              <button
                type="button"
                className="btn btn--ghost section-move section-move--down"
                disabled={move.last}
                onClick={() => move.by(1)}
              >
                <Icon icon="chevron-down" />
                <Trans>Move down</Trans>
              </button>
            </Tooltip>
          </>
        )}
        {scope !== null && changed.length > 0 && (
          <button
            type="button"
            className="customize-link section-back"
            onClick={() => promptStore.reset(scope, resetPatch(id, changed), [titleKey, textKey])}
          >
            <Trans>Back to the general setting</Trans>
          </button>
        )}
        {scope === null && !own && changed.includes('text') && (
          <button
            type="button"
            className="customize-link section-original"
            onClick={() => promptStore.reset(scope, resetPatch(id, ['text']), [textKey])}
          >
            <Trans>Back to the original wording</Trans>
          </button>
        )}
        {row.deletable && (
          <button
            type="button"
            className="customize-link section-delete"
            onClick={() => (text.trim() ? setConfirming(true) : remove())}
          >
            <Trans>Delete</Trans>
          </button>
        )}
      </div>
      {confirming && (
        <ConfirmModal
          message={title.trim() ? t`Delete the section ${isolated}?` : t`Delete the new section?`}
          warning={t`Its text will be deleted too. Summaries already made stay as they are.`}
          confirmLabel={t`Delete`}
          cancelLabel={t`Cancel`}
          danger
          onConfirm={remove}
          onCancel={() => {
            setConfirming(false)
            // The title box was left for Delete without storing it.
            promptStore.blur(scope)
          }}
        />
      )}
    </div>
  )
}
