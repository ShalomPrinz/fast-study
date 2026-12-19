import { useEffect, useRef, useState } from 'react'
import { Trans } from '@lingui/react/macro'
import {
  createConnection,
  HEARTBEAT_TIMING,
  RESUBSCRIBE_DELAYS_MS,
  useConnectionState,
  type Connection,
  type WireStatus,
} from '@/services/connection'
import type { LibraryLecture } from '@/services/library'
import { createPinnedFetch, createPinnedInstaller } from '@/services/pinnedFetch'
import LecturesScreen from '@/screens/LecturesScreen'
import OfflineScreen from '@/screens/OfflineScreen'
import PairScreen from '@/screens/PairScreen'
import StatusScreen from '@/screens/StatusScreen'
import SummaryScreen from '@/screens/SummaryScreen'
import UpdateNotice from '@/screens/UpdateNotice'
import './App.css'
import '@/screens/screens.css'

// The app name is the brand, the same in every locale.
const APP_NAME = 'FastStudy'

export default function App() {
  const [connection] = useState(() =>
    createConnection(
      createPinnedFetch,
      RESUBSCRIBE_DELAYS_MS,
      HEARTBEAT_TIMING,
      createPinnedInstaller,
    ),
  )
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
      <UpdateNotice connection={connection} />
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
        <Online
          connection={connection}
          status={state.status}
          reconnecting={state.reconnecting ?? false}
        />
      )}
    </main>
  )
}

type Tab = 'status' | 'lectures'

// The open summary is a history entry, so Android's back button closes it.
function useOpenSummary() {
  const [open, setOpen] = useState<LibraryLecture | null>(null)
  const isOpen = useRef(false)
  isOpen.current = open !== null
  useEffect(() => {
    const onPop = () => setOpen(null)
    window.addEventListener('popstate', onPop)
    return () => {
      window.removeEventListener('popstate', onPop)
      // Leaving the online screens with a summary open drops its entry, so back is not spent on it.
      if (isOpen.current) window.history.back()
    }
  }, [])
  return {
    open,
    show(lecture: LibraryLecture) {
      if (isOpen.current) return
      window.history.pushState({ summary: true }, '')
      setOpen(lecture)
    },
    close: () => window.history.back(),
  }
}

function Online({
  connection,
  status,
  reconnecting,
}: {
  connection: Connection
  status: WireStatus | null
  reconnecting: boolean
}) {
  const [tab, setTab] = useState<Tab>('status')
  const summary = useOpenSummary()
  const gateway = connection.gateway()

  return (
    <>
      {reconnecting && (
        <p className="banner" role="status">
          <Trans>Reconnecting to your computer…</Trans>
        </p>
      )}
      {summary.open && gateway ? (
        <SummaryScreen gateway={gateway} lecture={summary.open} onBack={summary.close} />
      ) : (
        <>
          <nav className="tabs">
            <button
              type="button"
              className="tabs__tab"
              aria-pressed={tab === 'status'}
              onClick={() => setTab('status')}
            >
              <Trans>Status</Trans>
            </button>
            <button
              type="button"
              className="tabs__tab"
              aria-pressed={tab === 'lectures'}
              onClick={() => setTab('lectures')}
            >
              <Trans>Lectures</Trans>
            </button>
          </nav>
          {tab === 'status' ? (
            <StatusScreen status={status} onUnpair={() => void connection.unpair()} />
          ) : (
            <LecturesScreen connection={connection} onOpen={summary.show} />
          )}
        </>
      )}
    </>
  )
}
