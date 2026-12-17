import React, { useEffect } from 'react'
import { Trans } from '@lingui/react/macro'
import ReactDOM from 'react-dom'
import Tooltip from './Tooltip'
import '@/styles/modal.css'
import '@/styles/button.css'
import './ConfirmModal.css'

interface Props {
  message: string
  postMessage?: string
  warning?: string
  detail?: React.ReactNode
  onConfirm: () => void
  onCancel: () => void
  // Set, Yes is disabled with this as its hint — the action it would replay is refused right now.
  confirmLocked?: string
  // Replace the default Yes / No where the action has a name of its own.
  confirmLabel?: string
  cancelLabel?: string
  // The confirm button is red, for an action that takes something away.
  danger?: boolean
}

export default function ConfirmModal({
  message,
  postMessage,
  warning,
  detail,
  onConfirm,
  onCancel,
  confirmLocked,
  confirmLabel,
  cancelLabel,
  danger,
}: Props) {
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onCancel()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onCancel])

  return ReactDOM.createPortal(
    <div className="modal-overlay" onClick={onCancel}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <p className="modal-message">{message}</p>
        {warning && <p className="modal-warning">{warning}</p>}
        {detail}
        {postMessage && <p className="modal-message modal-note">{postMessage}</p>}
        <div className="modal-actions">
          <Tooltip content={confirmLocked}>
            <button
              className={`btn ${danger ? 'btn--danger' : 'btn--primary'}`}
              onClick={onConfirm}
              disabled={!!confirmLocked}
            >
              {confirmLabel ?? <Trans>Yes</Trans>}
            </button>
          </Tooltip>
          <button className="btn btn--ghost" autoFocus onClick={onCancel}>
            {cancelLabel ?? <Trans>No</Trans>}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
