import { useState } from 'react'
import { Trans } from '@lingui/react/macro'

interface Props {
  // The heartbeat went quiet: the same place says so instead of "online".
  reconnecting: boolean
  onUnpair(): void
}

// The connection's one place on every online screen: online or reconnecting, and Unpair beside it.
export default function TopBar({ reconnecting, onUnpair }: Props) {
  const [confirming, setConfirming] = useState(false)

  return (
    <>
      <div className={reconnecting ? 'topbar topbar--reconnecting' : 'topbar'}>
        {reconnecting ? (
          <span className="topbar__state" role="status">
            <span className="topbar__dot topbar__dot--waiting" aria-hidden="true" />
            <Trans>Reconnecting to your computer…</Trans>
          </span>
        ) : (
          <span className="topbar__state" role="status">
            <span className="topbar__dot" aria-hidden="true" />
            <Trans>Computer online</Trans>
          </span>
        )}
        {!confirming && (
          <button
            type="button"
            className="button button--small button--danger-text"
            onClick={() => setConfirming(true)}
          >
            <Trans>Unpair</Trans>
          </button>
        )}
      </div>
      {confirming && (
        <div className="unpair">
          <p className="screen__hint">
            <Trans>
              Unpair this phone? To connect again you will need to scan a new pairing code.
            </Trans>
          </p>
          <div className="unpair__actions">
            <button type="button" className="button button--danger" onClick={onUnpair}>
              <Trans>Unpair</Trans>
            </button>
            <button type="button" className="button" onClick={() => setConfirming(false)}>
              <Trans>Cancel</Trans>
            </button>
          </div>
        </div>
      )}
    </>
  )
}
