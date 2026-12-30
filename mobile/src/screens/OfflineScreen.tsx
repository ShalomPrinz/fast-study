import { useState } from 'react'
import { Trans } from '@lingui/react/macro'

interface Props {
  // No network to try on: one line and a small Try again, so the saved lectures come first.
  noWifi: boolean
  onRetry(): void
  onPairAgain(): void
}

export default function OfflineScreen({ noWifi, onRetry, onPairAgain }: Props) {
  const [taps, setTaps] = useState(0)
  if (noWifi) {
    return (
      <div className="no-wifi">
        <p className="screen__lead" role="status">
          {/* Still no Wi-Fi changes nothing else: the line comes in again to answer the tap. */}
          <span key={taps} className={taps ? 'no-wifi__again' : undefined}>
            <Trans>You need Wi-Fi to connect to your computer.</Trans>
          </span>
        </p>
        <button
          type="button"
          className="button"
          onClick={() => {
            setTaps(taps + 1)
            onRetry()
          }}
        >
          <Trans>Try again</Trans>
        </button>
      </div>
    )
  }
  return (
    <section className="screen screen--offline">
      <h2 className="screen__title">
        <Trans>Open FastStudy on your computer</Trans>
      </h2>
      <p className="screen__lead">
        <Trans>The phone and the computer need to be on the same Wi-Fi.</Trans>
      </p>
      <button type="button" className="button button--primary" onClick={onRetry}>
        <Trans>Try again</Trans>
      </button>
      <p className="screen__hint">
        <Trans>Did the computer's network change?</Trans>
      </p>
      <button type="button" className="button" onClick={onPairAgain}>
        <Trans>Pair again</Trans>
      </button>
    </section>
  )
}
