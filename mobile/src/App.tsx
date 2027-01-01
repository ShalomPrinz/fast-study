import { useCallback, useEffect, useRef, useState } from 'react'
import { useLingui } from '@lingui/react/macro'
import {
  createConnection,
  HEARTBEAT_TIMING,
  RESUBSCRIBE_DELAYS_MS,
  useConnectionState,
  type Connection,
  type ConnectionState,
  type WireStatus,
} from '@/services/connection'
import { hasLan, onNetworkChanged } from '@/services/lan'
import type { Spot } from '@/services/bookmarks'
import type { LibraryLecture } from '@/services/library'
import { createDoneMarks, type DoneMarks } from '@/services/done'
import { createSummaryCorpus, type SummaryCorpus } from '@/services/summaryCorpus'
import { createOffline, type Offline } from '@/services/offline'
import { visibleJobs, watchDownloads, type WireJob } from '@/services/downloads'
import type { Gateway } from '@/services/gateway'
import {
  createPinnedFetch,
  createPinnedInstaller,
  createPinnedUpload,
} from '@/services/pinnedFetch'
import { onShared, pickFiles, type Share } from '@/services/share'
import {
  createUpdater,
  nativeAppVersion,
  useUpdateState,
  type UpdateState,
} from '@/services/update'
import { createUploads, useUploads, type UploadTarget, type Uploads } from '@/services/upload'
import BottomBar, { type Tab } from '@/screens/BottomBar'
import CleanScreen from '@/screens/CleanScreen'
import ConnectingScreen from '@/screens/ConnectingScreen'
import DownloadScreen from '@/screens/DownloadScreen'
import HomeScreen from '@/screens/HomeScreen'
import LocalNetworkScreen from '@/screens/LocalNetworkScreen'
import OfflineScreen from '@/screens/OfflineScreen'
import PairScreen from '@/screens/PairScreen'
import SavedLectures from '@/screens/SavedLectures'
import SettingsScreen from '@/screens/SettingsScreen'
import ShareScreen from '@/screens/ShareScreen'
import StatusScreen from '@/screens/StatusScreen'
import StudyScreen from '@/screens/StudyScreen'
import SummaryScreen from '@/screens/SummaryScreen'
import { createBackEntry, type BackEntry } from '@/screens/backEntry'
import brandIcon from '@/assets/brand-icon.svg'
import UpdateSheet from '@/screens/UpdateSheet'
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
      createPinnedUpload,
      createPinnedInstaller,
      hasLan,
    ),
  )
  const state = useConnectionState(connection)
  // The newest share waiting for its send form; it waits through pairing and offline too.
  const [shared, setShared] = useState<Share | null>(null)
  const [uploads] = useState(createUploads)
  const [offlineSaves] = useState(() => createOffline(connection))
  const [marks] = useState(() => createDoneMarks(connection))
  const [corpus] = useState(() => createSummaryCorpus(connection))
  // Downloads this phone started, listed on Status whatever became of them; for this run of the app.
  const [mine, setMine] = useState<ReadonlySet<string>>(() => new Set())

  const readable = READABLE.includes(state.kind)
  const summary = useOpenSummary(readable)
  const clean = useClean(readable)
  const layerOpen = summary.open !== null || clean.open
  // The computer went: a course's page and a search end, once no summary or Clean screen shows over them.
  const homeGone = !HOME_SHOWS.includes(state.kind) && !layerOpen
  const page = useCoursePage(homeGone)
  const search = useSearch(homeGone)
  // A share's form covers an open summary, the Clean screen, a course's page or a search while online, and
  // gives it back once done.
  const covering =
    state.kind === 'online' &&
    shared !== null &&
    (layerOpen || page.course !== null || search.query !== '')
  const reading = covering ? null : summary.open
  const cleaning = clean.open && !covering
  // What takes the place of the screens under the title.
  const layered = reading !== null || cleaning
  // Back closes that form first, leaving what it covers open.
  const formEntry = useBackEntry('shareForm', () => setShared(null))
  useEffect(() => formEntry.current?.set(covering), [formEntry, covering])

  // Offered on the tab screens only, never over a form, a summary, a course's page or a search.
  const update = useUpdate(
    connection,
    state.kind === 'online',
    shared !== null || layerOpen || page.course !== null || search.query !== '',
  )

  // Offline until something else than another try shows, so the saved list stays put through a retry.
  const offline = useRef(false)
  if (state.kind !== 'connecting') offline.current = state.kind === 'offline'

  useEffect(() => onShared(setShared), [])
  useEffect(() => marks.start(), [marks])

  useEffect(() => {
    void connection.start()
    // Back in the foreground, or on another network, a phone not online tries anew; nothing runs on a timer.
    const onVisible = () => {
      if (document.visibilityState === 'visible') connection.resume()
    }
    document.addEventListener('visibilitychange', onVisible)
    const stopNetwork = onNetworkChanged(onVisible)
    return () => {
      stopNetwork()
      document.removeEventListener('visibilitychange', onVisible)
      connection.stop()
    }
  }, [connection])

  return (
    <main className="app">
      <h1 className="app__title">
        <img className="app__icon" src={brandIcon} alt="" />
        {APP_NAME}
      </h1>
      {state.kind === 'unpaired' && <PairScreen onPaired={(p) => void connection.paired(p)} />}
      {state.kind === 'repair' && (
        <PairScreen notice={state.reason} onPaired={(p) => void connection.paired(p)} />
      )}
      {state.kind === 'connecting' && !layered && <ConnectingScreen retry={offline.current} />}
      {state.kind === 'offline' && !layered && (
        <OfflineScreen
          noWifi={state.noWifi ?? false}
          onRetry={() => void connection.connect()}
          onPairAgain={() => connection.pairAgain()}
        />
      )}
      {offline.current && !layered && (
        <SavedLectures marks={marks} onOpen={summary.show} onClean={clean.show} />
      )}
      {state.kind === 'local_network_denied' && (
        <LocalNetworkScreen onRetry={() => void connection.connect()} />
      )}
      {state.kind === 'online' && (
        <Online
          connection={connection}
          status={state.status}
          reconnecting={state.reconnecting ?? false}
          shared={shared}
          mine={mine}
          uploads={uploads}
          offlineSaves={offlineSaves}
          marks={marks}
          corpus={corpus}
          query={search.query}
          onQuery={search.setQuery}
          update={update.state}
          onUpdate={update.show}
          listed={page.course}
          onList={page.show}
          layered={layered}
          layerOpen={layerOpen}
          onOpen={summary.show}
          onClean={clean.show}
          onShare={setShared}
          onShareDone={(id, jobId) => {
            // A newer share that arrived meanwhile keeps its form.
            setShared((current) => (current?.id === id ? null : current))
            if (jobId) setMine((prev) => new Set(prev).add(jobId))
          }}
        />
      )}
      {cleaning && <CleanScreen offline={offlineSaves} onBack={clean.close} />}
      {reading && !summary.studying && (
        <SummaryScreen
          connection={connection}
          marks={marks}
          lecture={reading}
          at={summary.at}
          onBack={summary.close}
          onStudy={summary.study}
        />
      )}
      {reading && summary.studying && (
        <StudyScreen connection={connection} lecture={reading} onBack={summary.closeStudy} />
      )}
      {update.open && (
        <UpdateSheet state={update.state} onInstall={update.install} onClose={update.close} />
      )}
    </main>
  )
}

// Where an open summary or the Clean screen stays: the desktop going offline or coming back does not close them.
const READABLE: ConnectionState['kind'][] = ['online', 'connecting', 'offline']

// The open summary and its Study with AI screen are a history entry each, so Android's back button closes
// them one at a time; `readable` ending closes both.
function useOpenSummary(readable: boolean) {
  const [open, setOpen] = useState<LibraryLecture | null>(null)
  const [at, setAt] = useState<Spot | undefined>()
  const [studying, setStudying] = useState(false)
  const isOpen = useRef(false)
  isOpen.current = open !== null
  const entry = useBackEntry('summary', () => setOpen(null))
  const studyEntry = useBackEntry('study', () => setStudying(false))
  // Taken off once the summary is closed, so a course's page or a search that ends with it goes in the same step.
  useEffect(() => {
    if (open === null) entry.current?.set(false)
  }, [entry, open])
  // The same function every time: a keystroke would otherwise draw all the search results again.
  const show = useCallback(
    (lecture: LibraryLecture, spot?: Spot) => {
      if (isOpen.current) return
      entry.current?.set(true)
      setOpen(lecture)
      setAt(spot)
    },
    [entry],
  )
  const closeStudy = useCallback(() => {
    studyEntry.current?.set(false)
    setStudying(false)
  }, [studyEntry])
  useEffect(() => {
    // Their entries go too, so back is not spent on them.
    if (readable || !isOpen.current) return
    closeStudy()
    entry.current?.set(false)
    setOpen(null)
  }, [entry, closeStudy, readable])
  return {
    open: readable ? open : null,
    at,
    studying,
    show,
    study() {
      // A one-tap study can end after the summary closed.
      if (!isOpen.current) return
      studyEntry.current?.set(true)
      setStudying(true)
    },
    closeStudy,
    close: () => setOpen(null),
  }
}

// Where Home, and so its search and a course's page over it, shows or is about to again.
const HOME_SHOWS: ConnectionState['kind'][] = ['online', 'connecting']

// The course whose page is open over Home, by name, and a history entry as an open summary is; `ended`
// closes it.
function useCoursePage(ended: boolean) {
  const [course, setCourse] = useState<string | null>(null)
  const entry = useBackEntry('course', () => setCourse(null))
  // Follows the page, so an entry taken off goes in the same step as any that closes with it.
  useEffect(() => entry.current?.set(course !== null), [entry, course])
  useEffect(() => {
    if (!ended) return
    // At once, for that same one step.
    entry.current?.set(false)
    setCourse(null)
  }, [entry, ended])
  return { course, show: setCourse }
}

// The Home search's words. While there are any they are a history entry, so Android's back clears them
// instead of leaving the app; `ended` clears them too, as it closes a course's page.
function useSearch(ended: boolean) {
  const [query, setQuery] = useState('')
  const entry = useBackEntry('search', () => {
    setQuery('')
    window.scrollTo(0, 0)
  })
  useEffect(() => entry.current?.set(query !== ''), [entry, query])
  useEffect(() => {
    if (!ended) return
    entry.current?.set(false)
    setQuery('')
  }, [entry, ended])
  return { query, setQuery }
}

// The Clean screen, a history entry as an open summary is.
function useClean(readable: boolean) {
  const [open, setOpen] = useState(false)
  const entry = useBackEntry('clean', () => setOpen(false))
  const set = useCallback(
    (shown: boolean) => {
      entry.current?.set(shown)
      setOpen(shown)
    },
    [entry],
  )
  useEffect(() => {
    if (!readable) set(false)
  }, [readable, set])
  return {
    open: open && readable,
    show() {
      set(true)
      window.scrollTo(0, 0)
    },
    close: () => set(false),
  }
}

// The update sheet, a history entry as an open summary is. It opens by itself once per launch for each
// newer version the desktop has, and hides while `busy`; only its Install downloads anything.
function useUpdate(connection: Connection, online: boolean, busy: boolean) {
  const [updater] = useState(() => createUpdater(nativeAppVersion))
  const state = useUpdateState(updater)
  const [wanted, setWanted] = useState(false)
  const open = wanted && online && !busy
  const entry = useBackEntry('update', () => setWanted(false))
  useEffect(() => entry.current?.set(open), [entry, open])
  const hello = connection.hello()
  useEffect(() => {
    if (online && hello) void updater.check(hello.version)
  }, [updater, online, hello])
  useEffect(() => {
    if (online && !busy && updater.takeOffer()) setWanted(true)
  }, [updater, online, busy, state])
  return {
    state,
    open,
    show: () => setWanted(true),
    close: () => setWanted(false),
    install() {
      const gateway = connection.gateway()
      if (gateway) void updater.install(gateway).then((opened) => opened && setWanted(false))
    },
  }
}

// A back-closable layer (backEntry.ts) for this component's life; `onBack` may change between renders.
function useBackEntry(key: string, onBack: () => void) {
  const back = useRef(onBack)
  back.current = onBack
  const entry = useRef<BackEntry | null>(null)
  useEffect(() => {
    const created = createBackEntry(window, key, () => back.current())
    entry.current = created
    return () => {
      created.dispose()
      entry.current = null
    }
  }, [key])
  return entry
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
  uploads,
  offlineSaves,
  marks,
  corpus,
  query,
  onQuery,
  update,
  onUpdate,
  listed,
  onList,
  layered,
  layerOpen,
  onOpen,
  onClean,
  onShare,
  onShareDone,
}: {
  connection: Connection
  status: WireStatus | null
  reconnecting: boolean
  shared: Share | null
  mine: ReadonlySet<string>
  uploads: Uploads
  offlineSaves: Offline
  marks: DoneMarks
  corpus: SummaryCorpus
  // The Home search's words, '' while there is no search.
  query: string
  onQuery(query: string): void
  update: UpdateState
  // Settings' update row.
  onUpdate(): void
  // The course whose page is open over Home; null while none is.
  listed: string | null
  onList(course: string | null): void
  // A summary or the Clean screen shows in place of the tab screens and their bar.
  layered: boolean
  // Also while a share's form covers it.
  layerOpen: boolean
  onOpen(lecture: LibraryLecture, at?: Spot): void
  onClean(): void
  // Files picked in the app, for the same form as a share.
  onShare(share: Share): void
  // The share's id and its started download's job id, or null when none started.
  onShareDone(id: string, jobId: string | null): void
}) {
  const [tab, setTab] = useState<Tab>('home')
  // The window scrolls, not the tab's screen, so a tab shown by a tap or a sent share starts at its top.
  const showTab = (next: Tab) => {
    setTab(next)
    window.scrollTo(0, 0)
  }
  // The share whose form is up, for a download's answer that lands after its form has gone.
  const shownShare = useRef<string | null>(null)
  useEffect(() => {
    shownShare.current = shared?.id ?? null
    return () => {
      shownShare.current = null
    }
  }, [shared?.id])
  // A search or a course's page, which Home keeps under whatever covers it.
  const held = query !== '' || listed !== null
  // A sent share shows on Status, which ends both; a summary or the Clean screen over them keeps them.
  const showSent = () => {
    if (layerOpen && held) return
    onList(null)
    onQuery('')
    showTab('status')
  }
  // For that same late answer: what Home shows by then stays.
  const holding = useRef(false)
  holding.current = held
  const covered = shared !== null || layered
  const gateway = connection.gateway()
  const downloads = visibleJobs(useDownloads(gateway), mine)
  const sending = useUploads(uploads)
  const { t } = useLingui()
  // The notification's words; Android shows them while the app is closed, so they are set here.
  const noticeOf = ({ lecture }: UploadTarget) => ({
    channel: t`Uploads`,
    uploading: t`Uploading ${lecture}`,
    done: t`Uploaded ${lecture}`,
    failed: t`${lecture} failed to upload`,
    cancel: t`Cancel`,
  })

  return (
    <>
      {shared !== null && (
        <ShareScreen
          key={shared.id}
          connection={connection}
          share={shared}
          onDownload={(jobId) => {
            onShareDone(shared.id, jobId)
            if (shownShare.current === shared.id) showSent()
            else if (!holding.current) setTab('status')
          }}
          onUpload={(target, plan) => {
            // Offline in between: the form stays, and Upload works again once the desktop is back.
            if (!gateway) return
            uploads.start(gateway, target, plan, noticeOf(target))
            onShareDone(shared.id, null)
            showSent()
          }}
          onClose={() => onShareDone(shared.id, null)}
        />
      )}
      {/* Home with a search or a course's page stays under what covers it, to be there at once on the way back. */}
      {tab === 'home' && (!covered || held) && (
        <HomeScreen
          connection={connection}
          marks={marks}
          corpus={corpus}
          query={query}
          onQuery={onQuery}
          listed={listed}
          onList={onList}
          covered={covered}
          onOpen={onOpen}
        />
      )}
      {!covered && listed === null && (
        <>
          {tab === 'status' && (
            <StatusScreen
              status={status}
              downloads={downloads}
              uploads={sending}
              onCancelUpload={(id) => uploads.cancel(id)}
              onPickFiles={() =>
                void pickFiles().then(
                  (share) => share && onShare(share),
                  () => {},
                )
              }
            />
          )}
          {tab === 'offline' && (
            <DownloadScreen
              connection={connection}
              marks={marks}
              offline={offlineSaves}
              onClean={onClean}
            />
          )}
          {tab === 'settings' && (
            <SettingsScreen
              reconnecting={reconnecting}
              onUnpair={() => void connection.unpair()}
              update={update}
              onUpdate={onUpdate}
            />
          )}
          <BottomBar
            current={tab}
            onSelect={(next) => {
              onQuery('')
              showTab(next)
            }}
          />
        </>
      )}
    </>
  )
}
