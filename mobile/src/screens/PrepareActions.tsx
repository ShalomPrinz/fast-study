import { Plural, Trans, useLingui } from '@lingui/react/macro'
import type { OfflineState } from '@/services/offline'

interface Props {
  // How many lectures each button acts on.
  save: number
  remove: number
  run: OfflineState['run']
  outcome: OfflineState['outcome']
  removing: OfflineState['removing']
  notRemoved: OfflineState['notRemoved']
  onSave(): void
  onRemove(): void
  onStop(): void
}

// The Offline page's buttons, progress and result, held above the bottom bar.
export default function PrepareActions({
  save,
  remove,
  run,
  outcome,
  removing,
  notRemoved,
  onSave,
  onRemove,
  onStop,
}: Props) {
  const { t } = useLingui()
  if (!save && !remove && !run && !outcome && !notRemoved) return null
  const busy = removing ? t`Wait until removing ends` : undefined

  return (
    <div className="prepare-actions">
      {run ? (
        <Run run={run} onStop={onStop} />
      ) : (
        <>
          {outcome && <Outcome {...outcome} />}
          {notRemoved > 0 && (
            <p className="notice notice--danger" role="alert">
              <Plural
                value={notRemoved}
                one="# summary could not be removed. Try again."
                other="# summaries could not be removed. Try again."
              />
            </p>
          )}
          {save > 0 && (
            <button
              type="button"
              className="button button--primary prepare-save"
              disabled={removing}
              title={busy}
              onClick={onSave}
            >
              <Plural value={save} one="Save # summary" other="Save # summaries" />
            </button>
          )}
          {remove > 0 && (
            <button
              type="button"
              className="button button--danger-text prepare-remove"
              disabled={removing}
              title={busy}
              onClick={onRemove}
            >
              <Trans>Remove {remove} from this phone</Trans>
            </button>
          )}
        </>
      )}
    </div>
  )
}

function Run({ run, onStop }: { run: NonNullable<OfflineState['run']>; onStop(): void }) {
  const { t } = useLingui()
  const { done, total, current, stopping } = run
  const position = done + 1
  return (
    <>
      <div className="progress prepare-progress">
        <span className="progress__label">
          <Trans>
            Saving {position} of {total}
          </Trans>
        </span>
        <span className="prepare-progress__lecture">
          <bdi>{current.name}</bdi>
        </span>
        <div
          className="progress__track"
          role="progressbar"
          aria-label={t`Saving summaries`}
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={done}
        >
          <div className="progress__fill" style={{ inlineSize: `${(done / total) * 100}%` }} />
        </div>
      </div>
      <button
        type="button"
        className="button prepare-stop"
        disabled={stopping}
        title={stopping ? t`Stopping after the current summary` : undefined}
        onClick={onStop}
      >
        <Trans>Stop</Trans>
      </button>
    </>
  )
}

function Outcome({ saved, failed, reason }: NonNullable<OfflineState['outcome']>) {
  return (
    <div className="prepare-outcome" role="status">
      <p>
        {reason === 'finished' && <Trans>Saving is done.</Trans>}
        {reason === 'stopped' && <Trans>Saving was stopped.</Trans>}
        {reason === 'offline' && <Trans>Saving ended because the computer went offline.</Trans>}
        {reason === 'no_space' && <Trans>Saving ended because the phone is out of space.</Trans>}
      </p>
      <p>
        <Plural
          value={saved}
          _0="No summaries were saved."
          one="# summary saved."
          other="# summaries saved."
        />
      </p>
      {failed > 0 && (
        <p className="prepare-outcome__failed">
          <Plural
            value={failed}
            one="# summary failed. It stays ticked, so Save tries it again."
            other="# summaries failed. They stay ticked, so Save tries them again."
          />
        </p>
      )}
    </div>
  )
}
