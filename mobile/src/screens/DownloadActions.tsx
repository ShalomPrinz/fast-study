import { Plural, Trans, useLingui } from '@lingui/react/macro'
import type { OfflineState } from '@/services/offline'
import { CheckIcon } from './icons'

interface Props {
  // How many lectures the button downloads.
  count: number
  run: OfflineState['run']
  outcome: OfflineState['outcome']
  locked: string | undefined
  onDownload(): void
  onStop(): void
}

// The Offline page's button, progress and result, held above the bottom bar.
export default function DownloadActions({
  count,
  run,
  outcome,
  locked,
  onDownload,
  onStop,
}: Props) {
  if (run) {
    return (
      <div className="pick-actions">
        <Run run={run} onStop={onStop} />
      </div>
    )
  }
  const result = outcome && resultOf(outcome)
  if (!count && !result) return null
  return (
    <div className="pick-actions">
      {result}
      {count > 0 && (
        <button
          type="button"
          className="button button--primary pick-download"
          disabled={locked !== undefined}
          title={locked}
          onClick={onDownload}
        >
          <Plural value={count} one="Download # summary" other="Download # summaries" />
        </button>
      )}
    </div>
  )
}

function Run({ run, onStop }: { run: NonNullable<OfflineState['run']>; onStop(): void }) {
  const { t } = useLingui()
  const { done, total, stopping } = run
  const position = done + 1
  return (
    <div className="pick-run">
      <div className="progress">
        <span className="progress__label">
          <Trans>
            Downloading {position} of {total}
          </Trans>
        </span>
        <div
          className="progress__track"
          role="progressbar"
          aria-label={t`Downloading summaries`}
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={done}
        >
          <div className="progress__fill" style={{ inlineSize: `${(done / total) * 100}%` }} />
        </div>
      </div>
      <button
        type="button"
        className="button"
        disabled={stopping}
        title={stopping ? t`Stopping after the current summary` : undefined}
        onClick={onStop}
      >
        <Trans>Stop</Trans>
      </button>
    </div>
  )
}

// One line on how the last run ended: what went wrong, else what was saved; null for a stop before any was.
function resultOf({ saved, failed, reason }: NonNullable<OfflineState['outcome']>) {
  const problem =
    reason === 'offline' ? (
      <Trans>The computer went offline.</Trans>
    ) : reason === 'no_space' ? (
      <Trans>The phone is full.</Trans>
    ) : failed > 0 ? (
      <Plural
        value={failed}
        one="# summary was not downloaded. Try again."
        other="# summaries were not downloaded. Try again."
      />
    ) : null
  if (problem) {
    return (
      <p className="pick-result pick-result--failed" role="alert">
        {problem}
      </p>
    )
  }
  if (!saved) return null
  return (
    <p className="pick-result" role="status">
      <CheckIcon />
      <Plural value={saved} one="# summary saved" other="# summaries saved" />
    </p>
  )
}
