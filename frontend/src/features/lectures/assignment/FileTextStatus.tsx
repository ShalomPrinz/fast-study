import { Trans, useLingui } from '@lingui/react/macro'
import type { InFlightEntry, RunError } from '@/types'
import ServiceError from '@/shared/components/ServiceError'
import Icon from '@/shared/components/Icon'
import ProgressBar from '@/shared/components/ProgressBar'
import Tooltip from '@/shared/components/Tooltip'
import { useTimingStats } from '@/shared/hooks/useTimingStats'
import type { FileTextState } from './assignmentFileText'
import '@/styles/button.css'
import './AssignmentView.css'

// A file row's text status. A PDF gets an Extract / Re-extract button (a progress bar while Gemini runs);
// other types, converted by code, show only a check once read or a warning if unreadable.
export default function FileTextStatus({
  state,
  pdf,
  hasText,
  size,
  run,
  error,
  onExtract,
}: {
  state: FileTextState
  pdf: boolean
  hasText: boolean
  size: number
  run?: InFlightEntry
  error?: RunError
  onExtract: () => void
}) {
  const { t } = useLingui()
  const stats = useTimingStats(run ? 'assignment_file_text' : null, run?.size ?? size)
  if (state === 'transcribing') {
    const startedAt = run ? Date.parse(run.startedAt) : NaN
    return (
      <span className="assignment-file-progress" role="status" aria-label={t`Reading the file…`}>
        <ProgressBar
          stats={stats}
          startedAt={Number.isFinite(startedAt) ? startedAt : Date.now()}
        />
      </span>
    )
  }
  // A failed re-extract keeps the earlier text, which the AI chat still uses.
  const failedHint = !pdf
    ? t`Couldn't read this file. It is left out of the AI chat.`
    : state === 'retrying'
      ? hasText
        ? t`Reading this file again failed. Retrying shortly; Re-extract reads it now. The earlier text is still used in the AI chat.`
        : t`Couldn't read this file. Retrying shortly; Extract reads it now. It is left out of the AI chat until it is read.`
      : hasText
        ? t`Reading this file again failed. The earlier text is still used in the AI chat.`
        : t`Couldn't read this file. It is left out of the AI chat until it is read.`
  return (
    <>
      {(state === 'failed' || state === 'retrying') && (
        <Tooltip
          content={
            error ? (
              <>
                {failedHint}
                <br />
                <ServiceError failure={error} />
              </>
            ) : (
              failedHint
            )
          }
        >
          <span
            className="assignment-file-text assignment-file-text--failed"
            role="img"
            aria-label={failedHint}
          >
            <Icon icon="warning" />
          </span>
        </Tooltip>
      )}
      {state === 'ready' && (
        <Tooltip content={t`Read — included in the AI chat`}>
          <span
            className="assignment-file-text assignment-file-text--ready"
            role="img"
            aria-label={t`Read — included in the AI chat`}
          >
            <Icon icon="check" />
          </span>
        </Tooltip>
      )}
      {pdf && (
        <Tooltip
          content={hasText ? t`Read this PDF with Gemini again` : t`Read this PDF with Gemini`}
        >
          <button className="btn btn--ghost assignment-file-extract" onClick={onExtract}>
            <Icon icon="rotate" />
            {hasText ? <Trans>Re-extract</Trans> : <Trans>Extract</Trans>}
          </button>
        </Tooltip>
      )}
    </>
  )
}
