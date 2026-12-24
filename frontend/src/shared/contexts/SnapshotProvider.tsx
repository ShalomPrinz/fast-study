import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { t } from '@lingui/core/macro'
import type { Course, RunnerStatus, InFlightEntry, Kind, RunError, RunKind } from '@/types'
import { runAll, fetchRunnerStatus, fetchTree } from '@/services/backend'
import { isConnectionError } from '@/services/http'
import { toast } from '@/services/toaster'
import { inFlightKey, parseInFlightKey } from '@/shared/utils/inFlightKey'
import { isFiguresError, isQuotaError } from '@/shared/utils/runError'
import {
  failedRunSentence,
  failureId,
  type FailedRun,
  type ServiceFailure,
} from '@/shared/i18n/serviceErrors'
import { serviceErrorNode } from '@/shared/components/ServiceError'
import LectureLead, {
  AssignmentLead,
  AssignmentFileLead,
  MergedLead,
  MergedSummaryLead,
} from '@/shared/components/LectureLead'
import { announceNotices } from '@/shared/utils/notices'
import { failureNode } from '@/shared/utils/failure'
import { useReportOnce } from '@/shared/hooks/useReportOnce'
import { useNotify } from '@/shared/hooks/useNotify'
import { refreshSides } from '@/shared/utils/refreshSides'
import { createTreeTurns, type Sides } from '@/shared/utils/treeTurns'
import { sortLectures } from '@/shared/utils/lectureSort'
import { announcePdfWarnings } from '@/shared/utils/pdfWarnings'
import { CourseTreeContext } from './CourseTreeContext'
import { RunnerStatusContext, type UpdateKind } from './RunnerStatusContext'

interface ProviderProps {
  sendUpdate?: (kind: UpdateKind, message: ReactNode) => void
  children: ReactNode
}

const BOTH = { runner: true, tree: true }

// Refetches `/status` and `/tree` as one pair in one render. `/status` goes alone, never waiting for a tree read, on
// a `runner`-only notify and right after a run starts, so a just-finished step may look pending until the tree lands.
export function SnapshotProvider({ sendUpdate, children }: ProviderProps) {
  const [status, setStatus] = useState<RunnerStatus | null>(null)
  const [courses, setCourses] = useState<Course[]>([])
  const [loaded, setLoaded] = useState(false)
  const [loadFailed, setLoadFailed] = useState(false)

  const sendUpdateRef = useRef(sendUpdate)
  useEffect(() => {
    sendUpdateRef.current = sendUpdate
  }, [sendUpdate])
  const {
    report: reportError,
    seed: seedError,
    prune: pruneErrors,
  } = useReportOnce<ReactNode>((node) => sendUpdateRef.current?.('error', node))
  // PDF render warnings ride the tree, so they are announced from it rather than from /status.
  const warningReports = useReportOnce((msg) => toast('warning', msg))

  // Overlapping /tree reads slow each other several-fold, so a refresh that meets one shares a single follow-up.
  const [treeTurns] = useState(createTreeTurns)
  const issued = useRef(0)
  // Per side, the read last applied: any newer one lands, even with a newer fetch in flight, or a notify stream
  // would drop every /status until it pauses. Kept apart so a lone /status never drops a pair's /tree.
  const applied = useRef({ status: 0, tree: 0 })
  const lastTreeRead = useRef(0)
  // The first applied status and tree carry errors and warnings from before load: seed-and-suppress them.
  const statusPrimed = useRef(false)
  const treePrimed = useRef(false)
  // Lectures whose run this window started, each with the last refresh id issued before the `started`
  // answer: the backend clears the old error before it serves any later request, so only those may hold it.
  const startedAt = useRef(new Map<string, number>())
  // `refreshUntil` callers, each told of every applied tree; one returns true once it is satisfied.
  const treeWaiters = useRef(new Set<(courses: Course[]) => boolean>())

  function applyStatus(fetched: RunnerStatus, id: number) {
    let s = fetched
    for (const [key, at] of startedAt.current) {
      if (id > at) startedAt.current.delete(key)
      else s = withoutError(s, key)
    }
    setStatus(s)
    const validKeys = new Set(Object.keys(s.errors))
    validKeys.add('runner-crash')
    pruneErrors(validKeys)
    // A toast shows on any page, so it names the lecture its key holds; the runner crash names its own.
    // A transient Gemini failure reads as one sentence naming the step instead of lead over headline.
    const toastNode = (key: string, failure: ServiceFailure, step?: string) => {
      const parsed = parseInFlightKey(key)
      if (!parsed) return serviceErrorNode(failure)
      const { course, lecture, kind, file } = parsed
      // A file's transcription failure has no sentence form: its lead names the file and its assignment.
      if (kind === 'assignment_file')
        return serviceErrorNode(
          failure,
          <AssignmentFileLead course={course} assignment={lecture} file={file ?? ''} />,
        )
      // Only a lecture or assignment run has a one-sentence toast; a merge or merged summary toasts lead plus headline.
      const run: FailedRun | null =
        kind === 'merged' || kind === 'merged_summary'
          ? null
          : kind === 'assignment'
            ? { kind, step: step ?? '', course, assignment: lecture }
            : { kind: 'lecture', step: step ?? '', course, lecture }
      const sentence = run && failedRunSentence(failure, run)
      if (sentence) return serviceErrorNode(failure, undefined, sentence)
      return serviceErrorNode(
        failure,
        kind === 'assignment' ? (
          <AssignmentLead course={course} assignment={lecture} />
        ) : kind === 'merged' ? (
          <MergedLead course={course} name={lecture} />
        ) : kind === 'merged_summary' ? (
          <MergedSummaryLead course={course} name={lecture} />
        ) : (
          <LectureLead course={course} lecture={lecture} />
        ),
      )
    }
    const announce = (key: string, failure: ServiceFailure, step?: string) =>
      statusPrimed.current
        ? reportError(key, failureId(failure), toastNode(key, failure, step))
        : seedError(key, failureId(failure))
    if (!s.runner.running && s.runner.lastError) {
      announce('runner-crash', s.runner.lastError)
    }
    // A quota toasts only on the lecture that hit the limit; the ones run-all then stopped at
    // summarize are `blocked`, or one batch would toast the same sentence once per lecture.
    for (const [key, error] of Object.entries(s.errors)) {
      if (isQuotaError(error.code) && error.blocked) continue
      // The lecture page's warning owns a cropping failure; a toast would shout over a finished summary.
      if (isFiguresError(error)) continue
      announce(key, error, error.step)
    }
    announceNotices('runner', s.notices)
    statusPrimed.current = true
  }

  // Either side may fail alone (the http client toasted it) and the other still applies; a side a notify
  // did not name is skipped, and both together land in one render.
  async function read(sides: Sides, treeSettled: () => void) {
    const id = ++issued.current
    if (sides.tree) lastTreeRead.current = id
    const status = sides.runner ? fetchRunnerStatus() : undefined
    const tree = sides.tree ? fetchTree() : undefined
    // The turn is the /tree's alone: a slow /status beside it must not hold back the next read.
    tree?.then(treeSettled, treeSettled)
    const [s, c] = await Promise.allSettled([status, tree])
    // Staleness is judged only now: a newer read may have applied this side while the other was still out.
    if (s.status === 'fulfilled' && s.value && id > applied.current.status) {
      applied.current.status = id
      applyStatus(s.value, id)
    }
    if (c.status === 'fulfilled' && c.value && id > applied.current.tree) {
      applied.current.tree = id
      setCourses(c.value)
      for (const w of treeWaiters.current) if (w(c.value)) treeWaiters.current.delete(w)
      announcePdfWarnings(c.value, warningReports, treePrimed.current)
      treePrimed.current = true
      setLoaded(true)
      setLoadFailed(false)
    } else if (c.status === 'rejected' && id === lastTreeRead.current && !treeTurns.waiting()) {
      // Only a failure with no newer tree fetch issued or waiting reaches here, or routes would flash "not found"
      // before that tree lands; settling it beats spinning forever behind a service that is down.
      setLoaded(true)
      setLoadFailed(true)
    }
  }

  const refresh = (sides: Sides = BOTH) => treeTurns.request(sides, read)

  useEffect(() => {
    void refresh()
  }, [])

  // Settling in the same task as `setCourses` lets the caller's navigation commit in that tree's render,
  // even when a notify's refetch lands it first; the refetch's own settling ends the wait regardless.
  async function refreshUntil(has: (courses: Course[]) => boolean) {
    let waiter!: (courses: Course[]) => boolean
    const landed = new Promise<void>((resolve) => {
      waiter = (courses) => {
        if (!has(courses)) return false
        resolve()
        return true
      }
    })
    treeWaiters.current.add(waiter)
    try {
      await Promise.race([landed, refresh()])
    } finally {
      treeWaiters.current.delete(waiter)
    }
  }

  useNotify((matched) => void refresh(refreshSides(matched)), ['runner', 'tree'])

  async function trigger() {
    try {
      const s = await runAll()
      if (s === 'empty_queue') {
        sendUpdateRef.current?.('info', t`Nothing to run - All pipelines complete`)
        return
      }
      if (s === 'all_in_flight') {
        sendUpdateRef.current?.('info', t`Nothing to run - All remaining pipelines already running`)
        return
      }
      setStatus(s)
    } catch (err) {
      if (isConnectionError(err)) return // already toasted centrally by the http client
      sendUpdateRef.current?.('error', failureNode(err))
    }
  }

  // A previous attempt's error would otherwise read as this run's outcome until a refresh shows it gone,
  // and a start-to-failure too quick for any refresh to see would leave an identical new error unannounced.
  function markStarted(course: string, lecture: string, kind: RunKind) {
    const key = inFlightKey(course, lecture, kind)
    startedAt.current.set(key, issued.current)
    pruneErrors(new Set(), (k) => k === key)
    setStatus((prev) => prev && withoutError(prev, key))
    // The pair may wait behind a tree read already out, so the run shows from a /status of its own.
    void refresh({ runner: true, tree: false })
    void refresh()
  }

  function isInFlight(course: string, lecture: string, kind: Kind): boolean {
    const key = inFlightKey(course, lecture, kind)
    return status?.inFlight.some((e) => inFlightKey(e.course, e.lecture, e.kind) === key) ?? false
  }

  function getInFlight(course: string, lecture: string, kind: Kind): InFlightEntry | null {
    const key = inFlightKey(course, lecture, kind)
    return status?.inFlight.find((e) => inFlightKey(e.course, e.lecture, e.kind) === key) ?? null
  }

  function getError(course: string, lecture: string, kind: Kind): RunError | null {
    const error = status?.errors[inFlightKey(course, lecture, kind)] ?? null
    return isFiguresError(error) ? null : error
  }

  function getFiguresError(course: string, lecture: string, kind: Kind): RunError | null {
    const error = status?.errors[inFlightKey(course, lecture, kind)] ?? null
    return isFiguresError(error) ? error : null
  }

  function getAssignmentRun(course: string, assignment: string): InFlightEntry | null {
    const key = inFlightKey(course, assignment, 'assignment')
    return status?.inFlight.find((e) => inFlightKey(e.course, e.lecture, e.kind) === key) ?? null
  }

  function getAssignmentError(course: string, assignment: string): RunError | null {
    return status?.errors[inFlightKey(course, assignment, 'assignment')] ?? null
  }

  // The database lists courses in raw directory order, so every consumer gets them by name here.
  const sortedCourses = useMemo(
    () =>
      courses
        .map((c) => ({
          ...c,
          lectures: sortLectures(c.lectures),
          recitations: sortLectures(c.recitations),
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [courses],
  )

  return (
    <CourseTreeContext.Provider
      value={{ courses: sortedCourses, loaded, loadFailed, refreshCourses: refresh, refreshUntil }}
    >
      <RunnerStatusContext.Provider
        value={{
          status,
          trigger,
          isInFlight,
          getInFlight,
          getError,
          getFiguresError,
          getAssignmentRun,
          getAssignmentError,
          markStarted,
        }}
      >
        {children}
      </RunnerStatusContext.Provider>
    </CourseTreeContext.Provider>
  )
}

function withoutError(s: RunnerStatus, key: string): RunnerStatus {
  if (!(key in s.errors)) return s
  const errors = { ...s.errors }
  delete errors[key]
  return { ...s, errors }
}
