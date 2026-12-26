import { useState } from 'react'
import { Trans } from '@lingui/react/macro'

interface Props {
  // The heartbeat went quiet: the state says so instead of "connected".
  reconnecting: boolean
  onUnpair(): void
}

// The link to the computer as a row of the Settings page, its one place in the app: its state and Unpair.
export default function ConnectionSetting({ reconnecting, onUnpair }: Props) {
  const [confirming, setConfirming] = useState(false)

  return (
    <div className="settings__row connection">
      <span>
        <Trans>Computer</Trans>
      </span>
      <span
        className={`connection__state ${reconnecting ? 'connection__state--reconnecting' : ''}`}
        role="status"
      >
        <span className="connection__dot" aria-hidden="true" />
        {reconnecting ? <Trans>Reconnecting…</Trans> : <Trans>Connected</Trans>}
      </span>
      {confirming ? (
        <div className="connection__confirm">
          <p className="screen__hint">
            <Trans>
              Unpair this phone? To connect again you will need to scan a new pairing code.
            </Trans>
          </p>
          <div className="connection__actions">
            <button type="button" className="button button--danger" onClick={onUnpair}>
              <Trans>Unpair</Trans>
            </button>
            <button type="button" className="button" onClick={() => setConfirming(false)}>
              <Trans>Cancel</Trans>
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          className="button button--quiet connection__unpair"
          onClick={() => setConfirming(true)}
        >
          <Trans>Unpair</Trans>
        </button>
      )}
    </div>
  )
}
