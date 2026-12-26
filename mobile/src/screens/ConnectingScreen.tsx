import { Trans } from '@lingui/react/macro'

interface Props {
  // Another try from the offline screen: shown at once, where a first one waits a moment (screens.css).
  retry: boolean
}

export default function ConnectingScreen({ retry }: Props) {
  return (
    <section className={retry ? 'connecting' : 'connecting connecting--first'} role="status">
      <span className="connecting__spinner" aria-hidden="true" />
      <p className="screen__lead">
        <Trans>Connecting to your computer…</Trans>
      </p>
    </section>
  )
}
