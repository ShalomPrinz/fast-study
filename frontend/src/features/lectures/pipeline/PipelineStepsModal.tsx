import { useEffect } from 'react'
import type { ReactNode } from 'react'
import ReactDOM from 'react-dom'
import { Trans } from '@lingui/react/macro'
import '@/styles/pipeline-card.css'
import './PipelineStepsModal.css'

interface Props {
  children: ReactNode
  onClose: () => void
}

// The full pipeline rows in a panel with one floating Close below it; a backdrop click or Escape closes too.
export default function PipelineStepsModal({ children, onClose }: Props) {
  useEffect(() => {
    // A dialog above (.modal-overlay) owns Escape. Capture runs before its handler can unmount it.
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape' && !document.querySelector('.modal-overlay')) onClose()
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [onClose])

  return ReactDOM.createPortal(
    <div className="steps-modal-overlay" onClick={onClose}>
      <div
        className="steps-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="steps-modal-title"
        data-testid="pipeline-steps-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="steps-modal-title" id="steps-modal-title">
          <Trans>Pipeline steps</Trans>
        </h2>
        <div className="pipeline-card lecture-pipeline">{children}</div>
      </div>
      <button
        className="steps-modal-close"
        data-testid="pipeline-steps-close"
        autoFocus
        onClick={(e) => {
          e.stopPropagation()
          onClose()
        }}
      >
        <Trans>Close</Trans>
      </button>
    </div>,
    document.body,
  )
}
