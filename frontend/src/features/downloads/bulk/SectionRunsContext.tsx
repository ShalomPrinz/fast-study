import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useSyncExternalStore,
} from 'react'
import type { ReactNode } from 'react'
import type { Kind } from '@/types'
import type { RunTarget, SectionRun } from '@/services/downloadServer'
import { fetchRuns, subscribeRuns } from '@/services/downloadServer'
import { runSectionKey } from '@/features/downloads/recordings/sections'
import { otherDownloadInto, useCourseJobActive } from '@/shared/contexts/DownloadJobsContext'
import { sameName } from '@/shared/utils/courseTree'
import { splitNames } from '@/shared/utils/splitNames'
import { sequencedRefresh } from '@/shared/utils/sequencedRefresh'
import { createCaptchaCatches } from '@/features/downloads/captcha/zoomCaptcha'
import { useDownloadsActions } from '@/features/downloads/session/DownloadsSessionContext'

// Module store of `GET /runs` by section id with per-section subscriptions; it outlives the provider,
// which clears it on unmount.
let runsBySection: ReadonlyMap<string, SectionRun> = new Map()
// The playlist runs nested under each section key, so a section can tell one is holding its rows.
let playlistRunsBySection: ReadonlyMap<string, readonly SectionRun[]> = new Map()
const NO_RUNS: readonly SectionRun[] = Object.freeze([])
let pausedRuns: readonly SectionRun[] = []
let activeCourses: ReadonlySet<string> = new Set()
// The unsupported targets of every run, by course then ref, for the row that has no run of its own to read.
let unsupportedTargets: ReadonlyMap<string, RunTarget> = new Map()
let engagedByCourse: ReadonlyMap<string, ReadonlySet<string>> = new Map()
const NO_REFS: ReadonlySet<string> = new Set()
// Paused run ids whose passcode prompt the user closed without cancelling; the banner reopens it.
let dismissedRuns: ReadonlySet<string> = new Set()
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

// Courses a section run is still walking — resolving a target before its job exists, or parked at a
// passcode gate, both of which no job reflects yet.
export function coursesWithActiveRuns(snapshot: readonly SectionRun[]): ReadonlySet<string> {
  return new Set(
    snapshot.filter((r) => r.status === 'running' || r.status === 'paused').map((r) => r.course),
  )
}

// The rows a walking run still holds, per course: every target it has yet to reach or whose download
// it started. A row in this set is not for the New view to select again.
export function engagedRefs(
  snapshot: readonly SectionRun[],
): ReadonlyMap<string, ReadonlySet<string>> {
  const byCourse = new Map<string, Set<string>>()
  for (const run of snapshot) {
    if (run.status !== 'running' && run.status !== 'paused') continue
    const refs = byCourse.get(run.course) ?? new Set<string>()
    for (const t of run.targets)
      if (t.disposition === 'pending' || t.disposition === 'queued') refs.add(t.ref)
    byCourse.set(run.course, refs)
  }
  return byCourse
}

// `otherDownloadInto`, plus the video and audio rows a walking run has yet to reach, which have no job.
// A row found unsupported before is likely a dead link, so it holds nothing.
export function anyDownloadInto(
  course: string,
  kind: Kind,
  name: string,
  ownRef: string,
  splits: boolean,
): boolean {
  if (otherDownloadInto(course, kind, name, ownRef, splits)) return true
  const names = [name, ...(splits ? splitNames(name) : [])]
  return [...runsBySection.values()].some(
    (run) =>
      run.course === course &&
      (run.status === 'running' || run.status === 'paused') &&
      run.targets.some(
        (t) =>
          t.disposition === 'pending' &&
          t.kind === kind &&
          t.ref !== ownRef &&
          t.media !== 'material' &&
          t.media !== 'assignment' &&
          t.media !== 'unsupported' &&
          (t.media === 'audio' ? [t.name] : [t.name, ...splitNames(t.name)]).some((other) =>
            names.some((n) => sameName(n, other)),
          ),
      ),
  )
}

function publish(snapshot: SectionRun[]) {
  runsBySection = new Map(snapshot.map((run) => [run.sectionId, run]))
  playlistRunsBySection = nestedRuns(snapshot)
  activeCourses = coursesWithActiveRuns(snapshot)
  engagedByCourse = engagedRefs(snapshot)
  unsupportedTargets = unsupportedTargetsOf(snapshot)
  const paused = snapshot.filter((run) => run.status === 'paused')
  // Same parked ids keep the previous array, or every ping would re-render the banner. Keyed by id
  // alone: a consumer reading a mutable field must widen this comparison first.
  if (paused.length !== pausedRuns.length || paused.some((run, i) => run.id !== pausedRuns[i].id))
    pausedRuns = paused
  // A run that left its gate forgets the dismissal, so its next gate prompts again.
  if ([...dismissedRuns].some((id) => !paused.some((run) => run.id === id)))
    dismissedRuns = new Set([...dismissedRuns].filter((id) => paused.some((run) => run.id === id)))
  notify()
}

// Every target a run recorded unsupported, keyed `course\0ref`.
export function unsupportedTargetsOf(
  snapshot: readonly SectionRun[],
): ReadonlyMap<string, RunTarget> {
  const out = new Map<string, RunTarget>()
  for (const run of snapshot)
    for (const t of run.targets)
      if (t.disposition === 'unsupported') out.set(`${run.course}\0${t.ref}`, t)
  return out
}

// Groups the playlist runs by the section key they sit under; a section's own run is not nested.
export function nestedRuns(snapshot: readonly SectionRun[]): ReadonlyMap<string, SectionRun[]> {
  const nested = new Map<string, SectionRun[]>()
  for (const run of snapshot) {
    const section = runSectionKey(run.sectionId)
    if (section === run.sectionId) continue
    const runs = nested.get(section)
    if (runs) runs.push(run)
    else nested.set(section, [run])
  }
  return nested
}

function notify() {
  for (const listener of listeners) listener()
}

// Closes a paused run's prompt without cancelling the run, which keeps waiting at its gate.
export function dismissPasscode(runId: string) {
  if (dismissedRuns.has(runId)) return
  dismissedRuns = new Set([...dismissedRuns, runId])
  notify()
}

export function reopenPasscode(runId: string) {
  if (!dismissedRuns.has(runId)) return
  dismissedRuns = new Set([...dismissedRuns].filter((id) => id !== runId))
  notify()
}

// Guard only — the runs themselves come from the module store, not from the context value.
const SectionRunsContext = createContext(false)

// One section's run, or null — always for the id-less synthetic bucket. A stable `null` lets a
// section with no run bail out of every ping.
export function useSectionRun(sectionId: string | null): SectionRun | null {
  if (!useContext(SectionRunsContext))
    throw new Error('useSectionRun must be used inside <SectionRunsProvider>')
  return useSyncExternalStore(
    subscribe,
    useCallback(
      () => (sectionId === null ? null : (runsBySection.get(sectionId) ?? null)),
      [sectionId],
    ),
  )
}

// The playlist runs inside one section, or a stable empty array — always for the synthetic bucket.
export function usePlaylistRuns(sectionId: string | null): readonly SectionRun[] {
  if (!useContext(SectionRunsContext))
    throw new Error('usePlaylistRuns must be used inside <SectionRunsProvider>')
  return useSyncExternalStore(
    subscribe,
    useCallback(
      () => (sectionId === null ? NO_RUNS : (playlistRunsBySection.get(sectionId) ?? NO_RUNS)),
      [sectionId],
    ),
  )
}

// Every run parked at a passcode gate, whichever course or segment it belongs to — a paused run is
// the one status waiting on the user, and its own `SectionGroup` may be off-screen or undiscovered.
export function usePausedRuns(): readonly SectionRun[] {
  if (!useContext(SectionRunsContext))
    throw new Error('usePausedRuns must be used inside <SectionRunsProvider>')
  return useSyncExternalStore(subscribe, () => pausedRuns)
}

// Whether the user closed this run's passcode prompt; false for no run.
export function usePasscodeDismissed(runId: string | null): boolean {
  if (!useContext(SectionRunsContext))
    throw new Error('usePasscodeDismissed must be used inside <SectionRunsProvider>')
  return useSyncExternalStore(subscribe, () => runId !== null && dismissedRuns.has(runId))
}

// The refs a walking run holds in this course; a stable empty set when none does.
export function useEngagedRefs(course: string): ReadonlySet<string> {
  if (!useContext(SectionRunsContext))
    throw new Error('useEngagedRefs must be used inside <SectionRunsProvider>')
  return useSyncExternalStore(
    subscribe,
    useCallback(() => engagedByCourse.get(course) ?? NO_REFS, [course]),
  )
}

// The code and params a run recorded for this row when it found it unsupported; null when no run did.
// A target keeps its object identity until its snapshot is replaced, so a ping re-renders only such rows.
export function useUnsupportedTarget(course: string, ref: string): RunTarget | null {
  if (!useContext(SectionRunsContext))
    throw new Error('useUnsupportedTarget must be used inside <SectionRunsProvider>')
  return useSyncExternalStore(
    subscribe,
    useCallback(() => unsupportedTargets.get(`${course}\0${ref}`) ?? null, [course, ref]),
  )
}

// Whether a section run is still walking this course; read through `useCourseDownloading`, the one
// "something is downloading into this course" answer.
function useCourseRunActive(course: string): boolean {
  if (!useContext(SectionRunsContext))
    throw new Error('useCourseRunActive must be used inside <SectionRunsProvider>')
  return useSyncExternalStore(subscribe, () => activeCourses.has(course))
}

// Whether a download is still writing into this course: a non-terminal job, or a section run still
// walking it.
export function useCourseDownloading(course: string): boolean {
  const jobActive = useCourseJobActive(course)
  const runActive = useCourseRunActive(course)
  return jobActive || runActive
}

// Whether any section run is still walking; the restart confirmation reads it.
export function useAnyRunActive(): boolean {
  if (!useContext(SectionRunsContext))
    throw new Error('useAnyRunActive must be used inside <SectionRunsProvider>')
  return useSyncExternalStore(subscribe, () => activeCourses.size > 0)
}

// Reflects the downloader server's section runs, as `RunnerStatusContext` does the pipeline runner.
// See docs/BULK.md.
// `onCaptchaSolved` fires once per snapshot in which any target newly caught its zoom player past a
// captcha, never once per target.
export function SectionRunsProvider({
  children,
  onCaptchaSolved,
}: {
  children: ReactNode
  onCaptchaSolved?: () => void
}) {
  const { reconnectHint } = useDownloadsActions()
  // Fires the reconnect hint once per run id; `primed` seeds the first snapshot, since a run aborted
  // before load is history.
  const reported = useRef<Set<string>>(new Set())
  const primed = useRef(false)
  const onCaught = useRef(onCaptchaSolved)
  onCaught.current = onCaptchaSolved

  useEffect(() => {
    let cancelled = false
    // Per mount, so a remount seeds afresh instead of replaying catches that already happened.
    const caught = createCaptchaCatches()
    const handleSnapshot = (snapshot: SectionRun[]) => {
      if (cancelled) return
      for (const run of snapshot) {
        if (run.status !== 'reconnect' || reported.current.has(run.id)) continue
        if (primed.current) reconnectHint()
        reported.current.add(run.id)
      }
      primed.current = true
      if (caught(snapshot) > 0) onCaught.current?.()
      publish(snapshot)
    }
    // Sequenced because `done` is the last frame a run emits: an older `/runs` reply landing after it
    // would strand the section on "Downloading…" with nothing left to ping a correction.
    const onRunsChanged = sequencedRefresh(fetchRuns, handleSnapshot)
    const close = subscribeRuns(onRunsChanged)
    return () => {
      cancelled = true
      close()
      dismissedRuns = new Set()
      publish([])
      primed.current = false
      reported.current.clear()
    }
  }, [reconnectHint])

  return <SectionRunsContext.Provider value={true}>{children}</SectionRunsContext.Provider>
}
