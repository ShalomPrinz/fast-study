import { Trans } from '@lingui/react/macro'

interface Props {
  onRetry(): void
  onPairAgain(): void
}

export default function OfflineScreen({ onRetry, onPairAgain }: Props) {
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
