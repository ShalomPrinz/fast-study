import { Trans, useLingui } from '@lingui/react/macro'
import Icon from '@/shared/components/Icon'
import Tooltip from '@/shared/components/Tooltip'
import type { FileTextState } from './assignmentFileText'
import '@/styles/button.css'
import '@/styles/spinner.css'
import './AssignmentView.css'

// A file row's transcription status: a spinner while it is read, a Retry after a failure, a quiet check once done.
export default function FileTextStatus({
  state,
  onRetry,
}: {
  state: FileTextState
  onRetry: () => void
}) {
  const { t } = useLingui()
  if (state === 'transcribing') {
    const hint = t`Reading the file…`
    return (
      <Tooltip content={hint}>
        <span className="assignment-file-text" role="status" aria-label={hint}>
          <span className="spinner spinner--sm" aria-hidden />
        </span>
      </Tooltip>
    )
  }
  if (state === 'failed' || state === 'retrying')
    return (
      <Tooltip
        content={
          state === 'retrying'
            ? t`Couldn't read this file. Retrying shortly; Retry reads it now. It is left out of the AI chat until it is read.`
            : t`Couldn't read this file. It is left out of the AI chat until it is read.`
        }
      >
        <button className="btn btn--ghost assignment-file-retry" onClick={onRetry}>
          <Icon icon="rotate" />
          <Trans>Retry</Trans>
        </button>
      </Tooltip>
    )
  if (state === 'ready')
    return (
      <Tooltip content={t`Read — included in the AI chat`}>
        <span
          className="assignment-file-text assignment-file-text--ready"
          role="img"
          aria-label={t`Read — included in the AI chat`}
        >
          <Icon icon="check" />
        </span>
      </Tooltip>
    )
  return null
}
