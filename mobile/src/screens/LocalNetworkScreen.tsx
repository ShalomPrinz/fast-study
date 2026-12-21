import { Trans } from '@lingui/react/macro'
import { Companion } from '@/services/native'

export default function LocalNetworkScreen({ onRetry }: { onRetry(): void }) {
  return (
    <section className="screen screen--offline">
      <h2 className="screen__title">
        <Trans>Allow access to nearby devices</Trans>
      </h2>
      <p className="screen__lead">
        <Trans>
          FastStudy needs nearby devices (local network) access to reach your computer. Allow it, or
          turn it on in the app settings.
        </Trans>
      </p>
      <button type="button" className="button button--primary" onClick={onRetry}>
        <Trans>Try again</Trans>
      </button>
      <button type="button" className="button" onClick={() => void Companion.openAppSettings()}>
        <Trans>Open app settings</Trans>
      </button>
    </section>
  )
}
