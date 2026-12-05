import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import { Link, Navigate, useLocation, useMatch, useNavigate } from 'react-router-dom'
import { ResolvedMediaContext } from '@/features/downloads/session/ResolvedMediaContext'
import ModeToggle from '@/shared/components/ModeToggle'
import type { ModeConfig } from '@/shared/components/ModeToggle'
import type { Media } from '@/services/autoDownloader'
import type { Course } from '@/types'
import { useCourseTreeContext } from '@/shared/contexts/CourseTreeContext'
import PageHeader, { PageHeaderDot } from '@/shared/components/PageHeader'
import AccountStatus from '@/features/downloads/account/AccountStatus'
import { useAuthStatus } from '@/features/downloads/account/AuthStatusContext'
import { ROUTES, routeParam } from '@/shared/utils/routes'
import { editSourceRoute } from '@/shared/utils/url'
import { addedCoursePick } from '@/features/downloads/course-picker/addedCourse'
import { boxCourse, loadNoteFor } from '@/features/downloads/source/sourcePanel'
import { courseLoadNotice } from '@/shared/utils/courseLoadNotice'
import CourseSourceBar from '@/features/downloads/source/CourseSourceBar'
import EditSourcePanel from '@/features/downloads/source/EditSourcePanel'
import AddCoursePanel from '@/features/downloads/course-picker/AddCoursePanel'
import { useMoodleLockState } from '@/features/downloads/moodle-lock/MoodleLockContext'
import { moodleLocked } from '@/features/downloads/moodle-lock/moodleLock'
import Tooltip from '@/shared/components/Tooltip'
import { moodleBusyMessage } from './downloadErrors'
import ManualDownload from '@/features/downloads/manual/ManualDownload'
import MediaNote from '@/features/downloads/media-note/MediaNote'
import RecordingsSkeleton from '@/features/downloads/recordings/RecordingsSkeleton'
import FolderJobList from '@/features/downloads/jobs/FolderJobList'
import NewView from '@/features/downloads/recordings/NewView'
import ScopeControls from '@/features/downloads/source/ScopeControls'
import SectionGroup from '@/features/downloads/recordings/SectionGroup'
import CourseHome from '@/features/downloads/course-home/CourseHome'
import PausedRunsBanner from '@/features/downloads/bulk/PausedRunsBanner'
import DownloadsTabs from '@/features/downloads/tabs/DownloadsTabs'
import ExtensionGuide from '@/features/extension/ExtensionGuide'
import BrowserSwitch from '@/features/extension/BrowserSwitch'
import { readBrowser, saveBrowser, type Browser } from '@/features/extension/browsers'
import { usePickerLoading } from '@/features/downloads/course-picker/usePickerLoading'
import { useDownloadsTab } from '@/features/downloads/tabs/useDownloadsTab'
import type { Scope } from '@/features/downloads/source/scope'
import { MEDIA_KEY, readScope, writeScope } from '@/features/downloads/source/scope'
import {
  groupSections,
  sectionId,
  showsMediaSegment,
} from '@/features/downloads/recordings/sections'
import {
  RowEditsDispatchContext,
  RowEditsStateContext,
  RowLocksContext,
  useRowLocks,
} from '@/features/downloads/session/RowEditsContext'
import {
  useDownloadsActions,
  useDownloadsSession,
} from '@/features/downloads/session/DownloadsSessionContext'
import '@/styles/panel.css'
import '@/styles/pipeline-card.css'
import '@/styles/segmented.css'
import '@/styles/spinner.css'
import '@/styles/button.css'
import './DownloadsView.css'

// The section caption; no count while the course is loading or failed.
function RecordingsHead({ selected, count }: { selected: string; count: number | null }) {
  const { t } = useLingui()
  return (
    <div className="section-head">
      <h2 className="section-title" dir="auto">
        <Trans>Recordings · {selected}</Trans>
      </h2>
      {count !== null && <span className="section-count">{t`${count} found`}</span>}
    </div>
  )
}

function metaClass(shown: boolean): string {
  return shown ? 'downloads-meta-item' : 'downloads-meta-item downloads-meta-item--hidden'
}

// Downloads page: University (account, course sources, discovery), Extension (the setup guide) and
// Manual (paste a link) tabs under one frozen header. See docs/DOWNLOADS.md.
export default function DownloadsView() {
  const { t } = useLingui()
  const { courses, loaded, loadFailed } = useCourseTreeContext()
  const withSource = courses.filter((c) => c.source_url).length

  const { selected, pending, failed, items, edits, reconnectKey, loadKey } = useDownloadsSession()
  const pickerLoading = usePickerLoading()
  const { discover, close, reconnectHint, resolveMedia, rowEdits } = useDownloadsActions()
  // The university is optional on the init wall, so a user without one lands here with nothing to sign in to.
  const status = useAuthStatus().status
  const unconfigured = status?.unconfigured
  // Only a probe that came back "not connected" bars discovery; one still in flight or failed says nothing.
  const disconnected = status?.connected === false
  const locked = moodleLocked(useMoodleLockState())
  // An unconfigured site bars discovery too, but the nudge already covers it, so it has no note.
  const barred = unconfigured || disconnected || locked
  const blockReason = unconfigured
    ? null
    : disconnected
      ? t`Connect your university account first`
      : locked
        ? moodleBusyMessage()
        : null
  // The course picked in the box; the session's `selected` is the one whose recordings are loaded.
  const [chosen, setChosen] = useState(pending ?? failed?.course ?? selected ?? '')
  // The panels are nested routes, so this view (and its loaded course) stays mounted behind them.
  const navigate = useNavigate()
  const { state: locationState } = useLocation()
  const addMatch = useMatch(ROUTES.addCourse)
  const editMatch = useMatch(ROUTES.editSource)
  const editName = editMatch ? routeParam(editMatch.params.course) : null
  const panel: 'edit' | 'add' | null = addMatch ? 'add' : editMatch ? 'edit' : null
  const editCourse = editName ? courses.find((c) => c.name === editName) : undefined
  // Panels opened in-app carry this flag, so a close pops to the entry they were opened from and
  // leaves no duplicate; a panel URL opened cold has no such entry and replaces.
  const panelState = { fromDownloads: true }
  // Switching panels replaces and keeps the state, so Cancel still pops to where the first one opened from.
  const panelNav = panel ? { replace: true, state: locationState } : { state: panelState }
  function closePanel() {
    if ((locationState as { fromDownloads?: boolean } | null)?.fromDownloads) navigate(-1)
    else navigate(ROUTES.downloads, { replace: true })
  }
  // The scroller's offset, kept while the panel hides it (display:none drops the browser's own).
  const bodyRef = useRef<HTMLDivElement>(null)
  const scrollTop = useRef(0)
  useLayoutEffect(() => {
    if (!panel && bodyRef.current) bodyRef.current.scrollTop = scrollTop.current
  }, [panel])
  const [addedName, setAddedName] = useState<string | null>(null)
  // A pick made while discovery was barred loads once the bar lifts; held by name so the load sees
  // the course's source URL as it is then.
  const [deferred, setDeferred] = useState<string | null>(null)
  const shown = boxCourse(chosen, editName, !!editCourse)
  const chosenCourse = courses.find((c) => c.name === shown)
  const [tab, selectTab] = useDownloadsTab()
  const [browser, setBrowser] = useState<Browser>(readBrowser)
  // Held here rather than in the session, so leaving the page drops every lock.
  const { locks, lock } = useRowLocks()
  // Mirrored into a ref so `read` keeps the dispatch bag's identity stable across keystrokes.
  const rows = useRef({ edits, locks })
  useEffect(() => {
    rows.current = { edits, locks }
  }, [edits, locks])
  const read = useCallback(() => rows.current, [])
  const dispatch = useMemo(() => ({ ...rowEdits, lock, read }), [rowEdits, lock, read])

  useEffect(() => {
    if (deferred && !barred) {
      setDeferred(null)
      const course = courses.find((c) => c.name === deferred)
      if (course?.source_url) void discover(course, { wait: true })
    }
  }, [deferred, barred, courses, discover])

  // Loads a course now, or once discovery is no longer barred (closing what is open meanwhile).
  function loadCourse(course: Course, wait: boolean) {
    if (barred) {
      close()
      setDeferred(course.name)
    } else void discover(course, { wait })
  }

  // A course just added joins the tree a refresh later, so the pick waits for it.
  useEffect(() => {
    if (!addedName) return
    const pick = addedCoursePick(courses, addedName)
    if (!pick) return
    setAddedName(null)
    setChosen(pick.course.name)
    if (pick.load) loadCourse(pick.course, false)
    // Fires once per added name; loadCourse is a fresh closure each render.
  }, [addedName, courses])

  function pickCourse(name: string) {
    const course = courses.find((c) => c.name === name)
    setChosen(name)
    // A course with no source opens the picker at once; a Moodle list already open is kept, not refetched.
    if (course && !course.source_url) navigate(editSourceRoute(name), panelNav)
    else if (panel) closePanel()
    if (!course || (name === selected && !deferred) || name === pending) return
    setDeferred(null)
    if (!course.source_url) return close()
    loadCourse(course, false)
  }

  const [scope, setScope] = useState<Scope>(readScope)
  function chooseScope(next: Scope) {
    setScope(next)
    writeScope(next)
  }
  // A paused section run's prompt lives in All, so open it on that run's media.
  function showAll(media: Media) {
    try {
      localStorage.setItem(MEDIA_KEY, media)
    } catch {
      // Storage blocked: All opens on its last media.
    }
    chooseScope('all')
  }

  const countOf = (media: Media) => items.filter((i) => i.media === media).length

  // Order matters: it drives the segment order and the default side (videos).
  const allMediaModes: Record<Media, ModeConfig> = {
    video: { label: t`Videos`, count: countOf('video'), icon: 'lecture' },
    material: { label: t`Materials`, count: countOf('material'), icon: 'file' },
    assignment: {
      label: t`Assignments`,
      count: countOf('assignment'),
      icon: 'document',
    },
    unknown: { label: t`Unknown`, count: countOf('unknown'), icon: 'question' },
  }
  const mediaModes = Object.fromEntries(
    Object.entries(allMediaModes).filter(([media, { count }]) =>
      showsMediaSegment(media as Media, count ?? 0),
    ),
  ) as Partial<Record<Media, ModeConfig>>

  const emptyState: Record<Media, string> = {
    video: t`No recordings found.`,
    material: t`No materials found.`,
    assignment: t`No assignments found.`,
    unknown: t`No files of unknown type found.`,
  }

  // The skeleton cannot know the new course's segments: Videos, Materials and Assignments always show,
  // so the stored side stands in unless it is Unknown, which appears only with content.
  const storedMedia = localStorage.getItem(MEDIA_KEY)
  const skeletonMedia: Media =
    storedMedia && storedMedia !== 'unknown' && storedMedia in allMediaModes
      ? (storedMedia as Media)
      : 'video'

  // Why a pick shows no recordings while discovery is barred; a loading course shows the skeleton instead.
  // Not above a failure of this very course: the error already says it, and a note that lapses with the
  // gate's cooldown would shift the error. The disconnected note says something the error does not.
  const loadNote =
    chosenCourse?.source_url && selected !== shown && pending !== shown
      ? loadNoteFor(blockReason, failed?.course === shown, disconnected)
      : null
  // At most one of the three names a course; the box stays on it through a failure.
  const headCourse = pending ?? failed?.course ?? selected
  const name = headCourse ?? ''
  const failedCourse = failed ? courses.find((c) => c.name === failed.course) : undefined

  return (
    <ResolvedMediaContext.Provider value={resolveMedia}>
      <main className="main-view main-view--page downloads-page">
        <PageHeader
          title={t`Downloads`}
          meta={
            // Every tab's meta, and the loading line, share one grid cell with the others hidden, so the
            // header keeps the tallest one's height and the tab row never moves.
            <div className="downloads-meta">
              {/* A button's height, held while the account chip is still loading and shows none. */}
              <span
                className="btn downloads-meta-item downloads-meta-item--hidden"
                aria-hidden="true"
              >
                &nbsp;
              </span>
              <div className={metaClass(tab === 'university')}>
                {/* Remounting on a reconnect hint forces a fresh probe: the cached status predates
                    the 401 that raised the hint and would still read "connected". */}
                <AccountStatus key={reconnectKey} />
                <PageHeaderDot />
                <span>{t`${withSource} courses with a source`}</span>
              </div>
              <div className={metaClass(tab === 'extension')}>
                <Trans>A one-time setup of about three minutes.</Trans>
              </div>
              <div className={metaClass(tab === 'manual')}>
                <Trans>Download any open video, or add one from your computer.</Trans>
              </div>
              <div className={metaClass(tab === null)}>
                <Trans>Loading your data…</Trans>
              </div>
            </div>
          }
          loading={tab === 'university' && (!!pending || pickerLoading)}
          secondaryActions={
            <div className="downloads-header-rows">
              <DownloadsTabs
                tab={tab}
                onSelect={(next) => {
                  scrollTop.current = 0
                  if (panel) closePanel()
                  selectTab(next)
                }}
              />
              {tab === 'extension' && (
                <BrowserSwitch
                  browser={browser}
                  onSelect={(b) => {
                    setBrowser(b)
                    saveBrowser(b)
                  }}
                />
              )}
              {tab === 'university' && (
                <CourseSourceBar
                  chosen={chosenCourse?.name ?? ''}
                  names={courses.map((c) => c.name)}
                  onPick={pickCourse}
                  onEdit={() => navigate(editSourceRoute(shown), panelNav)}
                  onAdd={() => navigate(ROUTES.addCourse, panelNav)}
                  editing={panel === 'edit'}
                  adding={panel === 'add'}
                />
              )}
            </div>
          }
        />

        {/* Keyed by tab so each one opens at its own top rather than the last tab's scroll offset. */}
        {panel && (
          <div
            className={`page-body source-panel-page source-panel-page--${panel}`}
            data-panel={panel}
          >
            <div className="page-column">
              {panel === 'add' ? (
                <AddCoursePanel
                  onDone={(created) => {
                    if (!created) return closePanel()
                    setAddedName(created)
                    closePanel()
                  }}
                />
              ) : editCourse ? (
                <EditSourcePanel
                  key={editCourse.name}
                  course={editCourse}
                  loaded={selected === editCourse.name}
                  loading={pending === editCourse.name}
                  onLoad={(course) => {
                    setDeferred(null)
                    setChosen(course.name)
                    close()
                    loadCourse(course, true)
                  }}
                  onDone={closePanel}
                />
              ) : (
                loaded && <Navigate to={ROUTES.downloads} replace />
              )}
            </div>
          </div>
        )}

        {/* Hidden, not unmounted, behind a panel: the loaded course keeps its state. */}
        <div
          className="page-body"
          key={tab ?? 'loading'}
          ref={bodyRef}
          hidden={!!panel}
          onScroll={(e) => {
            if (!panel) scrollTop.current = e.currentTarget.scrollTop
          }}
        >
          <div className="page-column">
            {tab === null && (
              <div className="downloads-tab-loading">
                <div className="spinner" />
              </div>
            )}
            {tab === 'extension' && (
              <>
                <FolderJobList />
                <ExtensionGuide browser={browser} />
              </>
            )}
            {tab === 'manual' && <ManualDownload />}
            {tab === 'university' && (
              <>
                {unconfigured && (
                  <p className="downloads-site-nudge">
                    <Trans>
                      Choose your university in <Link to={ROUTES.settings}>Settings</Link> to
                      download from Moodle.
                    </Trans>
                  </p>
                )}

                {courseLoadNotice(courses, loaded, loadFailed) === 'failed' && (
                  <p className="source-list-failed">
                    <Trans>Courses failed to load.</Trans>
                  </p>
                )}

                {!chosen && !headCourse && !(loadFailed && !courses.length) && (
                  <CourseHome
                    courses={courses}
                    loaded={loaded || loadFailed}
                    onPick={pickCourse}
                    onAdd={() => navigate(ROUTES.addCourse, panelNav)}
                  />
                )}

                {chosenCourse && !chosenCourse.source_url && (
                  <p className="downloads-load-note" dir="auto">
                    <Trans>No source URL yet. Use the pencil to choose one.</Trans>
                  </p>
                )}
                {loadNote && <p className="downloads-load-note">{loadNote}</p>}

                {headCourse && (
                  <RecordingsHead selected={headCourse} count={selected ? items.length : null} />
                )}

                {pending && (
                  <RecordingsSkeleton
                    name={name}
                    media={skeletonMedia}
                    scope={scope}
                    fresh={!courses.find((c) => c.name === name)?.skipped?.length}
                  />
                )}

                {!pending && failed && (
                  <div className="recordings-error" role="alert">
                    <p className="recordings-error-headline" dir="auto">
                      {t`Couldn't load recordings for "${name}"`}
                    </p>
                    {failed.detail && <p className="recordings-error-detail">{failed.detail}</p>}
                    {failedCourse && (
                      <Tooltip content={locked ? moodleBusyMessage() : undefined}>
                        <button
                          className="btn btn--primary"
                          disabled={locked}
                          onClick={() => loadCourse(failedCourse, false)}
                        >
                          <Trans>Try again</Trans>
                        </button>
                      </Tooltip>
                    )}
                  </div>
                )}

                {selected && (
                  <>
                    <div className="recordings-panel">
                      <button className="recordings-close" onClick={close} aria-label={t`Close`}>
                        ×
                      </button>
                      <RowEditsDispatchContext.Provider value={dispatch}>
                        <RowEditsStateContext.Provider value={edits}>
                          <RowLocksContext.Provider value={locks}>
                            {scope === 'new' ? (
                              <>
                                <ScopeControls scope={scope} onScope={chooseScope} />
                                <NewView
                                  key={loadKey}
                                  course={selected}
                                  items={items}
                                  onReconnect={reconnectHint}
                                  onShowAll={showAll}
                                />
                              </>
                            ) : (
                              <ModeToggle
                                modes={mediaModes}
                                storageKey={MEDIA_KEY}
                                className="mode-toggle--cards"
                                wrap={(cards) => (
                                  <ScopeControls
                                    scope={scope}
                                    onScope={chooseScope}
                                    cards={cards}
                                  />
                                )}
                              >
                                {(media, selectMedia) => {
                                  const sections = groupSections(items, media)
                                  return (
                                    <>
                                      <MediaNote media={media} />
                                      <PausedRunsBanner
                                        course={selected}
                                        media={media}
                                        onSelectMedia={selectMedia}
                                        onShowNew={() => chooseScope('new')}
                                      />
                                      {!sections.length ? (
                                        <div className="recordings-status">{emptyState[media]}</div>
                                      ) : (
                                        sections.map((section) => {
                                          // No run identity for the synthetic bucket: an id would collide
                                          // with a real heading spelled the same — see docs/DOWNLOADS.md.
                                          const id = section.synthetic
                                            ? null
                                            : sectionId(selected, media, section.title)
                                          // The pile is per course and media too; one colon never matches a
                                          // run id, which always has two.
                                          const key = id ?? `${selected}:${media}`
                                          return (
                                            <SectionGroup
                                              key={key}
                                              collapseKey={key}
                                              section={{ ...section, id }}
                                              items={section.items}
                                              course={selected}
                                              onReconnect={reconnectHint}
                                            />
                                          )
                                        })
                                      )}
                                    </>
                                  )
                                }}
                              </ModeToggle>
                            )}
                          </RowLocksContext.Provider>
                        </RowEditsStateContext.Provider>
                      </RowEditsDispatchContext.Provider>
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        </div>
      </main>
    </ResolvedMediaContext.Provider>
  )
}
