import { Component, type ReactNode } from 'react'
import { Trans } from '@lingui/react/macro'

interface Props {
  children: ReactNode
}

// The app's last resort for an error while rendering: without it React takes the whole page down to a
// blank one. A reload starts the page anew, still paired.
export default class ErrorBoundary extends Component<Props, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    if (!this.state.failed) return this.props.children
    return (
      <main className="app">
        <section className="screen screen--error" role="alert">
          <h2 className="screen__title">
            <Trans>Something went wrong</Trans>
          </h2>
          <p className="screen__lead">
            <Trans>Reload the app to keep going. This phone stays paired.</Trans>
          </p>
          <button
            type="button"
            className="button button--primary"
            onClick={() => window.location.reload()}
          >
            <Trans>Reload</Trans>
          </button>
        </section>
      </main>
    )
  }
}
