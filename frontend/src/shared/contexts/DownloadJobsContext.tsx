import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useSyncExternalStore,
} from 'react'
import type { ReactNode } from 'react'
import type { Course, DownloadOperation, Kind } from '@/types'
import type { DownloadJob, FolderJob, JobSource, JobsSnapshot } from '@/services/downloadServer'
import { fetchJobs, subscribeJobs } from '@/services/downloadServer'
import type { Media, ResolvedMedia } from '@/services/autoDownloader'
import type { ServiceFailure } from '@/shared/i18n/serviceErrors'
import { sequencedRefresh } from '@/shared/utils/sequencedRefresh'
import { splitNames } from '@/shared/utils/splitNames'
import { sameName } from '@/shared/utils/courseTree'
import { isJobListed } from '@/shared/utils/jobTarget'
import { useCourseTreeContext } from './CourseTreeContext'

// One download job as the display atom for a titled ETA bar, whatever started it.
export interface JobState {
  id: string
  title: string
  course: string
  kind: Kind
  status: 'running' | 'done' | 'error' | 'cancelled'
  startedAt: number | null
  expectedBytes: number | null
  operation: DownloadOperation | null
  stalled: boolean
  source: JobSource
}

// A discovery row's job: adds the `ref` a per-job retry needs to re-issue `/download-item`
// (ref/course/title=lecture/kind).
export interface JobProgress extends JobState {
  ref: string
}

function isTerminal(job: { status: DownloadJob['status'] }): boolean {
  return job.status === 'done' || job.status === 'error' || job.status === 'cancelled'
}

// A snapshot job as a bar's display state; queued reads as running, with no start time yet.
// Note: `startedAt` is the server's epoch ms and the bar measures elapsed against the browser's
// `Date.now()` — this assumes both clocks agree; skew renders as an overflowed bar.
export function jobState(j: DownloadJob): JobState {
  return {
    id: j.id,
    title: j.lecture,
    course: j.course,
    kind: j.kind,
    status: j.status === 'queued' ? 'running' : j.status,
    startedAt: j.startedAt,
    expectedBytes: j.expectedBytes,
    operation: j.operation,
    stalled: j.stalled,
    source: j.source,
  }
}

// The whole-row aggregate the Download/Retry button and the section summary share: running if any
// job is non-terminal, else error if any failed, else cancelled if any was, else done, else null (no
// jobs). Retry-if-any-failed; a cancelled job is no failure, so it never asks for a retry.
export function rowStatus(jobs: readonly JobProgress[]): JobState['status'] | null {
  if (!jobs.length) return null
  if (jobs.some((j) => j.status === 'running')) return 'running'
  if (jobs.some((j) => j.status === 'error')) return 'error'
  if (jobs.some((j) => j.status === 'cancelled')) return 'cancelled'
  return 'done'
}

function targetKey(j: DownloadJob): string {
  return [j.course, j.lecture, j.kind, j.ref ?? ''].join('\0')
}

// A folder job's target: folder + `fileName`, which is still the requested name on any live job — the
// only kind that can vanish — and becomes the saved name once `done`, when it no longer matters.
function folderTargetKey(j: FolderJob): string {
  return [j.folder, j.fileName].join('\0')
}

// What reconciling needs of a job, app or folder alike.
type Tracked = Pick<DownloadJob, 'id' | 'status' | 'message' | 'code'>

export interface VanishState<J extends Tracked = DownloadJob> {
  active: ReadonlyMap<string, J>
  vanished: ReadonlyMap<string, J>
  boot?: string | null
}

// A non-terminal job that drops off `/jobs` under a changed `boot` id was lost with the server's memory
// (a restart): it becomes a codeless `error` job, kept until a new job for the same target replaces it,
// so the row offers a retry. Under the same boot it is a `done` eviction and is dropped silently; a
// missing id (older server) can't tell the two apart and fails it.
export function reconcileVanished(
  prev: VanishState,
  snapshot: DownloadJob[],
  boot: string | null = null,
): VanishState & { jobs: DownloadJob[] } {
  return reconcileTracked(prev, snapshot, boot, targetKey)
}

// The same reconciliation for folder jobs, keyed by their own target so the two never supersede each other.
export function reconcileVanishedFolder(
  prev: VanishState<FolderJob>,
  snapshot: FolderJob[],
  boot: string | null = null,
): VanishState<FolderJob> & { jobs: FolderJob[] } {
  return reconcileTracked(prev, snapshot, boot, folderTargetKey)
}

function reconcileTracked<J extends Tracked>(
  prev: VanishState<J>,
  snapshot: J[],
  boot: string | null,
  targetKey: (j: J) => string,
): VanishState<J> & { jobs: J[] } {
  const evicted = boot !== null && prev.boot === boot
  const ids = new Set(snapshot.map((j) => j.id))
  const targets = new Set(snapshot.map(targetKey))
  const vanished = new Map<string, J>()
  for (const j of prev.active.values())
    if (!ids.has(j.id) && !evicted)
      vanished.set(j.id, { ...j, status: 'error', message: null, code: null } as J)
  for (const [id, j] of prev.vanished)
    if (!ids.has(id) && !targets.has(targetKey(j))) vanished.set(id, j)
  for (const [id, j] of vanished) if (targets.has(targetKey(j))) vanished.delete(id)
  const active = new Map(snapshot.filter((j) => !isTerminal(j)).map((j) => [j.id, j]))
  return { active, vanished, boot, jobs: [...snapshot, ...vanished.values()] }
}

// Shared identity for "this row has no jobs". `useSyncExternalStore` compares snapshots by
// reference, so a fresh `[]` per read would re-render forever.
const EMPTY_JOBS: readonly JobProgress[] = Object.freeze([])

export type JobsByRef = ReadonlyMap<string, readonly JobProgress[]>

// A row's bucket key. Course-qualified because a ref names a Moodle item, not a course: two courses
// listing the same page share every ref, and must never see or retry each other's jobs.
function rowKey(course: string, ref: string): string {
  return `${course}\0${ref}`
}

// Groups a `/jobs` snapshot into the per-row buckets the UI reads, once per snapshot rather than
// once per row. Sorted by lecture so a zoom pair's two bars never reorder.
export function groupJobsByRef(snapshot: DownloadJob[]): JobsByRef {
  const byRef = new Map<string, JobProgress[]>()
  for (const j of snapshot) {
    // A null ref means the Chrome extension started the job, so it belongs to no discovery row.
    if (j.ref === null) continue
    const progress: JobProgress = { ...jobState(j), ref: j.ref }
    const key = rowKey(j.course, j.ref)
    const bucket = byRef.get(key)
    if (bucket) bucket.push(progress)
    else byRef.set(key, [progress])
  }
  for (const bucket of byRef.values())
    bucket.sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id))
  return byRef
}

// The miss case must be the shared `EMPTY_JOBS`, never a fresh array — see the constant.
// `readonly` is load-bearing: the hit case hands out the store's own bucket, which several rows read.
export function jobsForRef(byRef: JobsByRef, course: string, ref: string): readonly JobProgress[] {
  return byRef.get(rowKey(course, ref)) ?? EMPTY_JOBS
}

// One target's jobs within a ref bucket: a running job always stays (matched by ref); a settled one
// must match `name` (or one of its split names) and kind, so a renamed row doesn't inherit the old result.
export function jobsForTarget(
  jobs: readonly JobProgress[],
  name: string,
  kind: Kind,
): readonly JobProgress[] {
  const names = new Set([name, ...splitNames(name)])
  const scoped = jobs.filter((j) => !isTerminal(j) || (j.kind === kind && names.has(j.title)))
  // Keeps the shared identity when nothing is dropped, so an untouched row's snapshot stays stable.
  return scoped.length === jobs.length ? jobs : scoped.length ? scoped : EMPTY_JOBS
}

// Courses a non-terminal job is writing into — extension-started (null ref) jobs included, since they
// land in the course just the same.
export function coursesWithActiveJobs(snapshot: DownloadJob[]): ReadonlySet<string> {
  return new Set(snapshot.filter((j) => !isTerminal(j)).map((j) => j.course))
}

// Whether any job is still live, one saving into a computer folder included.
export function anyJobLive(snapshot: DownloadJob[], folders: readonly FolderJob[]): boolean {
  return [...snapshot, ...folders].some((j) => !isTerminal(j))
}

export type JobsById = ReadonlyMap<string, DownloadJob>

// Every job by id — the lookup for jobs no discovery row owns (the manual form's, `ref: null`),
// which `groupJobsByRef` drops.
export function indexJobsById(snapshot: DownloadJob[]): JobsById {
  return new Map(snapshot.map((j) => [j.id, j]))
}

const EMPTY_COURSE_JOBS: readonly DownloadJob[] = Object.freeze([])

export type JobsByCourse = ReadonlyMap<string, readonly DownloadJob[]>

// What a placeholder row reads of a job; two jobs equal on these render identically.
function sameShown(a: DownloadJob, b: DownloadJob): boolean {
  return (
    a.id === b.id &&
    a.lecture === b.lecture &&
    a.kind === b.kind &&
    a.status === b.status &&
    a.startedAt === b.startedAt &&
    a.expectedBytes === b.expectedBytes &&
    a.operation === b.operation &&
    a.stalled === b.stalled &&
    a.source === b.source
  )
}

// Live, named jobs per course, reusing a course's previous bucket when nothing it shows changed so
// that course's tree list does not re-render on another course's ping.
export function groupJobsByCourse(snapshot: DownloadJob[], prev: JobsByCourse): JobsByCourse {
  const next = new Map<string, DownloadJob[]>()
  for (const j of snapshot) {
    if (!j.lecture || j.status === 'error' || j.status === 'cancelled') continue
    const bucket = next.get(j.course)
    if (bucket) bucket.push(j)
    else next.set(j.course, [j])
  }
  for (const [course, bucket] of next) {
    const old = prev.get(course)
    if (old && old.length === bucket.length && old.every((j, i) => sameShown(j, bucket[i])))
      next.set(course, old as DownloadJob[])
  }
  return next
}

export function jobsForCourse(byCourse: JobsByCourse, course: string): readonly DownloadJob[] {
  return byCourse.get(course) ?? EMPTY_COURSE_JOBS
}

// Module store of the grouped snapshot with per-ref subscriptions; it outlives the provider, which
// clears it on unmount so no phantom jobs survive.
let jobsByRef: JobsByRef = new Map()
let activeCourses: ReadonlySet<string> = new Set()
let anyLive = false
let jobsById: JobsById = new Map()
let jobsByCourse: JobsByCourse = new Map()
let extensionJobList: readonly ExtensionJob[] = Object.freeze([])
// Extension downloads seen done by id, in the order first seen done; kept after the server's bridge evicts them.
// Session-only, so a reload empties it.
const recentDone = new Map<string, ExtensionJob>()
const listeners = new Set<() => void>()
let appJobs: DownloadJob[] = []
let courseTree: readonly Course[] = []
// `done` jobs the tree has listed once: their placeholder bridge is over, so a later rename or delete
// of the target must not bring the row back.
const settledJobs = new Set<string>()

// Settles every listed `done` job (every `done` one when `all`), then regroups the rest per course.
function regroupByCourse(all = false) {
  const ids = new Set(appJobs.map((j) => j.id))
  for (const id of settledJobs) if (!ids.has(id)) settledJobs.delete(id)
  for (const j of appJobs) {
    if (j.status !== 'done') continue
    if (
      all ||
      isJobListed(
        j,
        courseTree.find((c) => c.name === j.course),
      )
    )
      settledJobs.add(j.id)
  }
  jobsByCourse = groupJobsByCourse(
    appJobs.filter((j) => !settledJobs.has(j.id)),
    jobsByCourse,
  )
}

// The newest course tree, which may land before or after the `done` job it lists.
export function publishTree(courses: readonly Course[]) {
  courseTree = courses
  regroupByCourse()
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

// A download the browser extension started: a General-video one into a computer folder, or one into a lecture.
export type ExtensionJob =
  { type: 'folder'; job: FolderJob } | { type: 'lecture'; job: DownloadJob }

// The extension's jobs out of a snapshot: every folder job (all are the extension's) and the app jobs it started.
export function extensionJobsOf(
  app: readonly DownloadJob[],
  folders: readonly FolderJob[],
): ExtensionJob[] {
  return [
    ...folders.map((job): ExtensionJob => ({ type: 'folder', job })),
    ...app
      .filter((j) => j.via === 'extension')
      .map((job): ExtensionJob => ({ type: 'lecture', job })),
  ]
}

// Jobs not yet done (live, in order) first, then every done job (live or remembered, deduped by id),
// newest first by when it was first seen done, so a finished row moves once and never at eviction.
export function mergeExtensionJobs(
  live: readonly ExtensionJob[],
  remembered: ReadonlyMap<string, ExtensionJob>,
): ExtensionJob[] {
  const done = new Map(remembered)
  for (const j of live) if (j.job.status === 'done') done.set(j.job.id, j)
  return [...live.filter((j) => j.job.status !== 'done'), ...[...done.values()].reverse()]
}

// `first` is a load's first snapshot: its `done` jobs finished before this page could show them.
export function publish(snapshot: DownloadJob[], folders: readonly FolderJob[], first = false) {
  for (const [key, row] of startingRows) if (row.posted) startingRows.delete(key)
  jobsByRef = groupJobsByRef(snapshot)
  activeCourses = coursesWithActiveJobs(snapshot)
  anyLive = anyJobLive(snapshot, folders)
  jobsById = indexJobsById(snapshot)
  appJobs = snapshot
  regroupByCourse(first)
  const live = extensionJobsOf(snapshot, folders)
  for (const j of live) if (j.job.status === 'done') recentDone.set(j.job.id, j)
  extensionJobList = mergeExtensionJobs(live, recentDone)
  for (const listener of listeners) listener()
}

// Guard only — the jobs themselves come from the module store, not from the context value.
const DownloadJobsContext = createContext(false)

function useProviderGuard() {
  const mounted = useContext(DownloadJobsContext)
  if (!mounted) throw new Error('download job hooks must be used inside <DownloadJobsProvider>')
}

// The store's current map, for code that decides at an event (a submit) and must not read a render's snapshot.
export function getJobsByRef(): JobsByRef {
  return jobsByRef
}

// What a started download will write: the lecture name and kind it was sent with, and the row's best-known media.
export interface StartingTarget {
  name: string
  kind: Kind
  media: Media | ResolvedMedia | 'unsupported'
}

// Rows whose `/download-item` POST is unanswered, or (`posted`) answered with jobs the store has not
// yet reflected: the server holds the job back until auto resolves the item.
const startingRows = new Map<
  string,
  StartingTarget & { course: string; ref: string; posted: boolean }
>()

// Marks the row as starting; the returned settle clears it at once, or keeps it until the next `publish`
// when a returned job id is not yet in the store (a snapshot already carrying them proves the row reflected).
export function markRowStarting(
  course: string,
  ref: string,
  target: StartingTarget,
): (jobIds?: readonly string[]) => void {
  const key = rowKey(course, ref)
  const row = { ...target, course, ref, posted: false }
  startingRows.set(key, row)
  return (jobIds = []) => {
    if (jobIds.some((id) => !jobsById.has(id))) row.posted = true
    // A later clip retry of the same row may own the mark by now.
    else if (startingRows.get(key) === row) startingRows.delete(key)
  }
}

export function isRowStarting(course: string, ref: string): boolean {
  return startingRows.has(rowKey(course, ref))
}

// Whether another row's video or audio download (queued, running or just starting) writes into `name`,
// or with `splits` into its zoom parts. Jobs no row owns (manual form, extension) count too.
export function otherDownloadInto(
  course: string,
  kind: Kind,
  name: string,
  ownRef: string,
  splits: boolean,
): boolean {
  const names = [name, ...(splits ? splitNames(name) : [])]
  const hits = (other: string) => names.some((n) => sameName(n, other))
  const running = appJobs.some(
    (j) =>
      !isTerminal(j) &&
      j.course === course &&
      j.kind === kind &&
      j.ref !== ownRef &&
      j.media !== 'assignment' &&
      j.operation !== 'download:material' &&
      hits(j.lecture),
  )
  // A starting row has no job naming its parts yet, so any of them may be its target.
  return (
    running ||
    [...startingRows.values()].some(
      (r) =>
        r.course === course &&
        r.kind === kind &&
        r.ref !== ownRef &&
        r.media !== 'assignment' &&
        r.media !== 'material' &&
        (r.media === 'audio' ? [r.name] : [r.name, ...splitNames(r.name)]).some(hits),
    )
  )
}

// One row's jobs, by course and `ref`. A row with none reads the shared `EMPTY_JOBS` and never re-renders on a
// ping; a row with jobs gets a fresh bucket every snapshot.
export function useRowJobs(course: string, ref: string): readonly JobProgress[] {
  useProviderGuard()
  return useSyncExternalStore(
    subscribe,
    useCallback(() => jobsForRef(jobsByRef, course, ref), [course, ref]),
  )
}

// The whole map, for the bulk-queue summary — it re-derives every target's status from the current
// snapshot, so re-rendering it on every snapshot is the correct scope, not a leak.
export function useJobsByRef(): JobsByRef {
  useProviderGuard()
  return useSyncExternalStore(subscribe, () => jobsByRef)
}

// Whether a non-terminal download job is still writing into this course. Boolean snapshots, so a
// ping re-renders only the courses whose answer flipped; `useCourseDownloading` adds the section runs.
export function useCourseJobActive(course: string): boolean {
  useProviderGuard()
  return useSyncExternalStore(subscribe, () => activeCourses.has(course))
}

// Whether any download job is still live; the restart confirmation reads it.
export function useAnyJobActive(): boolean {
  useProviderGuard()
  return useSyncExternalStore(subscribe, () => anyLive)
}

// One job by id, or null while it is not (or no longer) on `/jobs` — a `done` job is evicted after a
// short bridge. The snapshot's own object, so it changes identity only when a refetch lands.
export function useJobById(id: string): DownloadJob | null {
  useProviderGuard()
  return useSyncExternalStore(
    subscribe,
    useCallback(() => jobsById.get(id) ?? null, [id]),
  )
}

export function getCourseJobs(course: string): readonly DownloadJob[] {
  return jobsForCourse(jobsByCourse, course)
}

// A course's named jobs not yet settled, for the tree's placeholder rows. A course with none reads the shared
// empty constant and never re-renders on a ping.
export function useCourseJobs(course: string): readonly DownloadJob[] {
  useProviderGuard()
  return useSyncExternalStore(
    subscribe,
    useCallback(() => getCourseJobs(course), [course]),
  )
}

// The extension's jobs for its tab: unfinished ones first, then done ones newest first.
export function useExtensionJobs(): readonly ExtensionJob[] {
  useProviderGuard()
  return useSyncExternalStore(subscribe, () => extensionJobList)
}

// Reflects the downloader server's jobs: each contentless `job:change` ping refetches `GET /jobs`,
// trusted as-is. See docs/JOBS.md.
// `onJobFailed` reports each job that failed after load, once; the caller owns how it is shown.
export function DownloadJobsProvider({
  children,
  onJobFailed,
}: {
  children: ReactNode
  onJobFailed: (job: DownloadJob | FolderJob, failure: ServiceFailure | null) => void
}) {
  const onFailed = useRef(onJobFailed)
  onFailed.current = onJobFailed
  const { courses } = useCourseTreeContext()
  useEffect(() => publishTree(courses), [courses])
  // Ids already toasted, so a failed job toasts once.
  // `primed` guards the first snapshot: its errors are history from before load and must not toast.
  const toastedIds = useRef<Set<string>>(new Set())
  const primed = useRef(false)
  const vanishState = useRef<VanishState>({ active: new Map(), vanished: new Map(), boot: null })
  const folderVanish = useRef<VanishState<FolderJob>>({
    active: new Map(),
    vanished: new Map(),
    boot: null,
  })

  useEffect(() => {
    let cancelled = false
    const handleSnapshot = ({ boot, jobs: raw, folderJobs: rawFolders }: JobsSnapshot) => {
      if (cancelled) return
      const { jobs: snap, ...next } = reconcileVanished(vanishState.current, raw, boot)
      vanishState.current = next
      const { jobs: folders, ...nextFolders } = reconcileVanishedFolder(
        folderVanish.current,
        rawFolders,
        boot,
      )
      folderVanish.current = nextFolders
      for (const job of [...snap, ...folders]) {
        if (job.status !== 'error') continue
        if (!primed.current) {
          toastedIds.current.add(job.id) // seed and suppress: history from before this session
        } else if (!toastedIds.current.has(job.id)) {
          const failure = job.message
            ? { message: job.message, code: job.code, params: job.params }
            : null
          onFailed.current(job, failure)
          toastedIds.current.add(job.id)
        }
      }
      publish(snap, folders, !primed.current)
      primed.current = true
    }
    // Sequenced: an older reply landing after the final `done` ping would republish the job as
    // `running` with nothing left to correct it.
    const onJobsChanged = sequencedRefresh(fetchJobs, handleSnapshot)
    const close = subscribeJobs(onJobsChanged)
    // Clearing on unmount keeps the store's lifetime equal to the provider's: without it, a remount
    // after the downloader went down renders the last snapshot forever (a failed refetch is a no-op).
    return () => {
      cancelled = true
      close()
      recentDone.clear()
      publish([], [])
      primed.current = false
      vanishState.current = { active: new Map(), vanished: new Map(), boot: null }
      folderVanish.current = { active: new Map(), vanished: new Map(), boot: null }
      toastedIds.current.clear()
    }
  }, [])

  return <DownloadJobsContext.Provider value={true}>{children}</DownloadJobsContext.Provider>
}
