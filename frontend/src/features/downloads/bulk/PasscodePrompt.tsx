import { useEffect, useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import ReactDOM from 'react-dom'
import Tooltip from '@/shared/components/Tooltip'
import type { PasscodeError } from '@/features/downloads/services/autoDownloader'
import '@/styles/modal.css'
import '@/styles/source-row.css'
import '@/styles/button.css'
import './PasscodePrompt.css'

export interface PasscodePromptProps {
  reason: PasscodeError['reason']
  busy: boolean
  onSubmit: (passcode: string, scope: 'course' | 'lecture') => void
  onCancel: () => void
  // Escape and an overlay click; omitted, they cancel like the Cancel button.
  onDismiss?: () => void
  // Set, Submit is disabled with this as its hint: the resume it would send is refused right now.
  submitLocked?: string
}

// Masked passcode modal — ConfirmModal's portal/Escape shape, which can't host an input.
// The parent unmounts it between openings, so a re-prompt mounts fresh with an empty field.
export default function PasscodePrompt({
  reason,
  busy,
  onSubmit,
  onCancel,
  onDismiss = onCancel,
  submitLocked,
}: PasscodePromptProps) {
  const { t } = useLingui()
  const [value, setValue] = useState('')
  const [justThisLecture, setJustThisLecture] = useState(false)

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onDismiss()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onDismiss])

  const message =
    reason === 'incorrect'
      ? t`That passcode didn't work. Try another one.`
      : t`Enter the zoom passcode for this recording`

  return ReactDOM.createPortal(
    <div className="modal-overlay" onClick={onDismiss}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <p className="modal-message">{message}</p>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (submitLocked) return
            onSubmit(value.trim(), justThisLecture ? 'lecture' : 'course')
          }}
        >
          <input
            className="source-row-input passcode-input"
            type="password"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder={t`Passcode`}
            dir="ltr"
            autoFocus
          />
          <label className="passcode-scope">
            <input
              type="checkbox"
              checked={justThisLecture}
              onChange={(e) => setJustThisLecture(e.target.checked)}
            />
            <Trans>just this lecture</Trans>
          </label>
          <div className="modal-actions">
            <button type="button" className="btn btn--ghost" onClick={onCancel}>
              <Trans>Cancel</Trans>
            </button>
            <Tooltip
              content={
                submitLocked ??
                (busy
                  ? t`Submitting the passcode…`
                  : !value.trim()
                    ? t`Enter the passcode first`
                    : undefined)
              }
            >
              <button
                type="submit"
                className="btn btn--primary"
                disabled={busy || !value.trim() || !!submitLocked}
              >
                <Trans>Submit</Trans>
              </button>
            </Tooltip>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  )
}
