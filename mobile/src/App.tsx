import { useEffect, useState } from 'react'
import { Trans } from '@lingui/react/macro'
import { createConnection, useConnectionState } from '@/services/connection'
import { createPinnedFetch } from '@/services/pinnedFetch'
import OfflineScreen from '@/screens/OfflineScreen'
import PairScreen from '@/screens/PairScreen'
import StatusScreen from '@/screens/StatusScreen'
import './App.css'
import '@/screens/screens.css'

// The app name is the brand, the same in every locale.
const APP_NAME = 'FastStudy'

export default function App() {
  const [connection] = useState(() => createConnection(createPinnedFetch))
  const state = useConnectionState(connection)

  useEffect(() => {
    void connection.start()
    // Back in the foreground, an offline phone tries once more; nothing runs on a timer.
    const onVisible = () => {
      if (document.visibilityState === 'visible') connection.resume()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      connection.stop()
    }
  }, [connection])

  return (
    <main className="app">
      <h1 className="app__title">{APP_NAME}</h1>
      {state.kind === 'unpaired' && <PairScreen onPaired={(p) => void connection.paired(p)} />}
      {state.kind === 'repair' && (
        <PairScreen notice={state.reason} onPaired={(p) => void connection.paired(p)} />
      )}
      {state.kind === 'connecting' && (
        <p className="app__lead">
          <Trans>Connecting to your computer…</Trans>
        </p>
      )}
      {state.kind === 'offline' && (
        <OfflineScreen
          onRetry={() => void connection.connect()}
          onPairAgain={() => connection.pairAgain()}
        />
      )}
      {state.kind === 'online' && (
        <StatusScreen status={state.status} onUnpair={() => void connection.unpair()} />
      )}
    </main>
  )
}
