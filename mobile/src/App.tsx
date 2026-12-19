import { useEffect, useRef, useState } from 'react'
import { Trans } from '@lingui/react/macro'
import {
  createConnection,
  useConnectionState,
  type Connection,
  type WireStatus,
} from '@/services/connection'
import type { LibraryLecture } from '@/services/library'
import { visibleJobs, watchDownloads, type WireJob } from '@/services/downloads'
import type { Gateway } from '@/services/gateway'
import { createPinnedFetch } from '@/services/pinnedFetch'
import { onShared } from '@/services/share'
import LecturesScreen from '@/screens/LecturesScreen'
import OfflineScreen from '@/screens/OfflineScreen'
import PairScreen from '@/screens/PairScreen'
import ShareScreen from '@/screens/ShareScreen'
import StatusScreen from '@/screens/StatusScreen'
import SummaryScreen from '@/screens/SummaryScreen'
import './App.css'
import '@/screens/screens.css'

// The app name is the brand, the same in every locale.
const APP_NAME = 'FastStudy'

export default function App() {
  const [connection] = useState(() => createConnection(createPinnedFetch))
  const state = useConnectionState(connection)
  // The newest shared text waiting for its download form; it waits through pairing and offline too.
  const [shared, setShared] = useState<string | null>(null)
  // Downloads this phone started, listed on Status whatever became of them; for this run of the app.
  const [mine, setMine] = useState<ReadonlySet<string>>(() => new Set())

  useEffect(() => onShared(setShared), [])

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
        <Online
          connection={connection}
          status={state.status}
          reconnecting={state.reconnecting ?? false}
          shared={shared}
          mine={mine}
          onShareDone={(text, jobId) => {
            // A newer share that arrived meanwhile keeps its form.
            setShared((current) => (current === text ? null : current))
            if (jobId) setMine((prev) => new Set(prev).add(jobId))
          }}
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

// The desktop's download jobs while online, re-read on every change it pushes.
function useDownloads(gateway: Gateway | null): WireJob[] {
  const [jobs, setJobs] = useState<WireJob[]>([])
  useEffect(() => {
    if (!gateway) return
    const controller = new AbortController()
    watchDownloads(gateway, setJobs, controller.signal)
    return () => controller.abort()
  }, [gateway])
  return jobs
}

function Online({
  connection,
  status,
  reconnecting,
  shared,
  mine,
  onShareDone,
}: {
  connection: Connection
  status: WireStatus | null
  reconnecting: boolean
  shared: string | null
  mine: ReadonlySet<string>
  // The share's text and its started download's job id, or null when the form was closed.
  onShareDone(text: string, jobId: string | null): void
}) {
  const [tab, setTab] = useState<Tab>('status')
  const summary = useOpenSummary()
  const gateway = connection.gateway()
  const downloads = visibleJobs(useDownloads(gateway), mine)

  return (
    <>
      {reconnecting && (
        <p className="banner" role="status">
          <Trans>Reconnecting to your computer…</Trans>
        </p>
      )}
      {shared !== null ? (
        <ShareScreen
          key={shared}
          connection={connection}
          text={shared}
          onStarted={(jobId) => {
            onShareDone(shared, jobId)
            setTab('status')
          }}
          onClose={() => onShareDone(shared, null)}
        />
      ) : summary.open && gateway ? (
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
            <StatusScreen
              status={status}
              downloads={downloads}
              onUnpair={() => void connection.unpair()}
            />
          ) : (
            <LecturesScreen connection={connection} onOpen={summary.show} />
          )}
        </>
      )}
    </>
  )
}
