import EmptyCard from '@/shared/components/EmptyCard'
import Tooltip from '@/shared/components/Tooltip'
import { Fragment, useState, type ReactNode } from 'react'
import { Plural, Trans, useLingui } from '@lingui/react/macro'
import { Link } from 'react-router-dom'
import type { InFlightEntry, Kind, Lecture, QueueEntry } from '@/types'
import { useRunnerStatus } from '@/shared/contexts/RunnerStatusContext'
import { useCourseTreeContext } from '@/shared/contexts/CourseTreeContext'
import { useAutoRun, useDriveEnabled } from '@/shared/contexts/SettingsContext'
import { useRemoteInflightState } from '@/features/lectures/pipeline/useRemoteInflightState'
import {
  FIGURES_RUNNING_LABEL,
  stageOf,
  stepPosition,
  visiblePipeline,
} from '@/features/lectures/pipeline/pipeline'
import { FIGURES_STEP } from '@/shared/utils/runError'
import { markRemoved, skippedStage } from '@/shared/utils/lectureProgress'
import { attachedMaterials } from '@/shared/utils/materials'
import { useSupportedMaterials } from '@/shared/contexts/SupportedMaterialsContext'
import PageHeader, { PageHeaderDot } from '@/shared/components/PageHeader'
import ProgressBar from '@/shared/components/ProgressBar'
import StatusNode, { type StatusNodeState } from '@/shared/components/StatusNode'
import Icon from '@/shared/components/Icon'
import { cancelRetry, runRetryNow, moveToFront, runPipeline } from '@/services/backend'
import RetryLine from '@/shared/components/RetryLine'
import { toast, toastInitResult } from '@/services/toaster'
import { toastFailure } from '@/shared/utils/failure'
import { assignmentRoute, lectureRoute } from '@/shared/utils/url'
import { assignmentStepLabel } from './assignmentSteps'
import { notQueued, notQueuedState, notQueuedTitle, optimisticQueue } from './notQueued'
import {
  canMoveToFront,
  headerState,
  isLectureRun,
  isPipelineRun,
  waitingRetries,
  type LectureRun,
} from './runnerState'
import '@/styles/panel.css'
import '@/styles/button.css'
import '@/styles/chip.css'
import '@/styles/pipeline-card.css'
import './RunnerView.css'

function findLecture(
  courses: ReturnType<typeof useCourseTreeContext>['courses'],
  course: string,
  lecture: string,
  kind: Kind,
): Lecture | null {
  const node = courses.find((c) => c.name === course)
  if (!node) return null
  const list = kind === 'recitation' ? node.recitations : node.lectures
  return list.find((l) => l.name === lecture) ?? null
}

interface RowProps {
  course: string
  lecture: string
  kind: Kind
  state: StatusNodeState
  // The status node's hover text, e.g. a not-queued row's last error.
  hint?: string
  chip?: ReactNode
  // Extra muted line under the title block, e.g. a waiting auto retry.
  note?: ReactNode
}

// The status node, title, course and chip every row here shows, whatever acts on it.
function RowContent({ course, lecture, kind, state, hint, chip, note }: RowProps) {
  return (
    <>
      <StatusNode state={state} hint={hint} />
      <div className="pipeline-row-body">
        <div className="row-title" dir="auto">
          {lecture}
        </div>
        <div className="row-course">
          <span dir="auto">{course}</span>
          {kind === 'recitation' && (
            <>
              {' · '}
              <Trans>recitation</Trans>
            </>
          )}
        </div>
        {note}
      </div>
      {chip}
    </>
  )
}

/** An in-flight lecture as a compact row; the whole row is the link to it. */
function LectureRow(props: RowProps) {
  return (
    <Link
      className="pipeline-row runner-row"
      to={lectureRoute(props.course, props.lecture, props.kind)}
    >
      <RowContent {...props} />
    </Link>
  )
}

/** An in-flight assignment run: no queue behind it, so no run-now or front action, only the link. */
function AssignmentRow({ entry }: { entry: InFlightEntry }) {
  const { t } = useLingui()
  const label = assignmentStepLabel(entry.step)
  const assignment = entry.lecture
  return (
    <Link className="pipeline-row runner-row" to={assignmentRoute(entry.course, entry.lecture)}>
      <StatusNode state="running" />
      <div className="pipeline-row-body">
        <div className="row-title" dir="auto">
          {t`Assignment · ${assignment}`}
        </div>
        <div className="row-course" dir="auto">
          {entry.course}
        </div>
      </div>
      <span className="chip chip--accent">{label ? t(label) : entry.step}</span>
    </Link>
  )
}

/** A waiting lecture: its text runs `onActivate` (inert when absent), and only the trailing icon
 *  opens the lecture, so acting on a row never navigates by accident. */
function ActionRow({ onActivate, ...props }: RowProps & { onActivate?: () => void }) {
  const { t } = useLingui()
  return (
    <div className="pipeline-row runner-row runner-row--split">
      {onActivate ? (
        <button type="button" className="runner-row-main" onClick={onActivate}>
          <RowContent {...props} />
        </button>
      ) : (
        <div className="runner-row-main">
          <RowContent {...props} />
        </div>
      )}
      <span className="runner-row-sep" aria-hidden="true" />
      <Tooltip content={t`Open lecture`}>
        <Link
          className="pipeline-icon-btn"
          to={lectureRoute(props.course, props.lecture, props.kind)}
          aria-label={t`Open lecture`}
        >
          <Icon icon="external-link" />
        </Link>
      </Tooltip>
    </div>
  )
}

/** The lecture the runner is actually on: its stage rail and its ETA, the one place on this page
 *  that shows more than a line. */
function FocusCard({ entry }: { entry: LectureRun }) {
  const { t } = useLingui()
  const { courses } = useCourseTreeContext()
  const driveEnabled = useDriveEnabled()
  const node = findLecture(courses, entry.course, entry.lecture, entry.kind)
  // Removed files count as present, so the rail and ETA match the backend's next step.
  const files = node ? markRemoved(node.files, node.removed) : null
  const materials = attachedMaterials(node?.materials ?? [], useSupportedMaterials())
  const remote = useRemoteInflightState({
    course: entry.course,
    lecture: entry.lecture,
    kind: entry.kind,
    files,
    materials,
    sourceAudio: node?.sourceAudio ?? null,
    sourceIsAudio: node?.sourceIsAudio ?? false,
    transcribePartial: node?.transcribePartial ?? null,
  })

  // The rail is the steps only — `video.mp4` is the input, not a stage the runner walks — minus
  // those a materials-only lecture skips.
  const steps = files
    ? visiblePipeline(driveEnabled, files, !!node?.sourceIsAudio).filter(
        (p) => p.step && !skippedStage(p.file, files, materials, !!node?.sourceIsAudio),
      )
    : []
  const position = stepPosition(steps, entry.step)

  return (
    <div className="focus-card">
      <div className="focus-head">
        <div>
          <div className="row-course" dir="auto">
            {entry.course}
          </div>
          <div className="focus-title" dir="auto">
            {entry.lecture}
          </div>
        </div>
        {position && (
          <span className="chip chip--accent">
            {t`Step ${position.number} of ${position.count}`}
          </span>
        )}
      </div>

      {steps.length > 0 && (
        <div className="stage-rail">
          {steps.map(({ file, step, stageLabel }, i) => {
            const done = files?.[file].exists ?? false
            const running = step === entry.step
            return (
              <Fragment key={file}>
                {i > 0 && <span className="stage-sep" />}
                <span className={`stage${running ? ' stage--current' : ''}`}>
                  <StatusNode state={done ? 'done' : running ? 'running' : 'pending'} />
                  {t(stageLabel)}
                </span>
              </Fragment>
            )
          })}
        </div>
      )}

      <div>
        {remote && (
          <ProgressBar
            stats={remote.timingStats}
            startedAt={remote.startedAt}
            completedFraction={remote.completedFraction}
          />
        )}
      </div>
    </div>
  )
}

// The guessed rows none of `held` already covers, matched on course, lecture and kind.
export function unheldGuess(
  guess: QueueEntry[],
  held: { course: string; lecture: string; kind: string }[],
): QueueEntry[] {
  return guess.filter(
    (g) => !held.some((r) => r.course === g.course && r.lecture === g.lecture && r.kind === g.kind),
  )
}

// Live view of the one runner queue: what it is on, what it will take next, and what has work
// left that nothing is scheduled to do.
export default function RunnerView() {
  const { t } = useLingui()
  const { status, trigger } = useRunnerStatus()
  const { courses } = useCourseTreeContext()
  const driveEnabled = useDriveEnabled()
  const autoRun = useAutoRun()

  const header = headerState(status)
  const inFlight = (status?.inFlight ?? []).filter(isPipelineRun)
  const waiting = waitingRetries(status?.errors ?? {})
  // "Run these now" moves the not-queued rows into the queue at once; the answer to `/run-all` drops the guess.
  const [guess, setGuess] = useState<QueueEntry[]>([])
  const realQueue = status?.queue ?? []
  // A guessed row the real queue or the runner already holds (a status landed mid-call) is not shown twice.
  const queue = [...realQueue, ...unheldGuess(guess, [...realQueue, ...inFlight])]
  const pending = notQueued(courses, [...queue, ...waiting], inFlight, driveEnabled)

  async function runAllNow() {
    setGuess(optimisticQueue(pending))
    try {
      await trigger()
    } finally {
      setGuess([])
    }
  }

  // Assignments never take the focus card: it reads a lecture's files and timing.
  const lectureRuns = inFlight.filter(isLectureRun)
  const [focus, ...alsoRunning] = lectureRuns
  const assignmentRuns = inFlight.filter((e) => e.kind === 'assignment')
  // One line for a page with nothing in any section; a lone empty section keeps only its title.
  const allEmpty =
    inFlight.length === 0 && queue.length === 0 && waiting.length === 0 && pending.length === 0
  const none = t`None`

  // Runs beside the runner, not through its queue — the same call as a lecture's "run remaining".
  async function runNow(course: string, lecture: string, kind: Kind) {
    try {
      toastInitResult(await runPipeline(course, lecture, kind), {
        busy: t`Pipeline already running`,
      })
    } catch (e) {
      toastFailure(e)
    }
  }

  // A real move reorders the list over SSE; `not_queued` means it started or left meanwhile.
  async function bumpToFront(course: string, lecture: string, kind: Kind) {
    try {
      const result = await moveToFront(course, lecture, kind)
      if (result.status === 'not_queued') toast('info', t`That lecture is no longer queued`)
    } catch (e) {
      toastFailure(e)
    }
  }

  const autoRunLabel = {
    full: t`Auto-run: the whole pipeline`,
    audio: t`Auto-run: audio only`,
    off: t`Auto-run: off`,
  }[autoRun]

  const meta: ReactNode[] = [
    header.kind !== 'idle' ? (
      <span className="page-header-state page-header-state--running">
        <span className="page-header-state-dot" />
        {header.kind === 'sweep' ? (
          t`Running · lecture ${header.current} of ${header.total}`
        ) : header.count > 0 ? (
          <Plural value={header.count} one="# lecture running" other="# lectures running" />
        ) : (
          <Trans>Now running</Trans>
        )}
      </span>
    ) : (
      <span>
        <Trans>Nothing running</Trans>
      </span>
    ),
    <span>{autoRunLabel}</span>,
  ]

  return (
    <main className="main-view main-view--page">
      <PageHeader
        title={t`Running pipelines`}
        meta={meta.map((item, i) => (
          <Fragment key={i}>
            {i > 0 && <PageHeaderDot />}
            {item}
          </Fragment>
        ))}
      />

      <div className="page-body">
        <div className="page-column runner-page">
          {allEmpty ? (
            <EmptyCard icon="check">
              <Trans>All caught up — every lecture is finished.</Trans>
            </EmptyCard>
          ) : (
            <div className="runner-grid">
              <div className="stack">
                <section>
                  <div className="section-head">
                    <h2 className="section-title">
                      <Trans>Now running</Trans>
                    </h2>
                    {lectureRuns.length > 0 && (
                      <span className="section-count">
                        <Plural
                          value={lectureRuns.length}
                          one="# lecture running"
                          other="# lectures running"
                        />
                      </span>
                    )}
                  </div>

                  {focus || assignmentRuns.length > 0 ? (
                    <>
                      {focus && (
                        <FocusCard
                          key={`${focus.course}||${focus.lecture}||${focus.kind}`}
                          entry={focus}
                        />
                      )}
                      {(alsoRunning.length > 0 || assignmentRuns.length > 0) && (
                        <div className="pipeline-card runner-also">
                          {alsoRunning.map((entry) => {
                            const stage = stageOf(entry.step)
                            return (
                              <LectureRow
                                key={`${entry.course}||${entry.lecture}||${entry.kind}`}
                                course={entry.course}
                                lecture={entry.lecture}
                                kind={entry.kind}
                                state="running"
                                chip={
                                  <span className="chip chip--accent">
                                    {stage
                                      ? t(stage.runningLabel ?? stage.stageLabel)
                                      : entry.step === FIGURES_STEP
                                        ? t(FIGURES_RUNNING_LABEL)
                                        : entry.step}
                                  </span>
                                }
                              />
                            )
                          })}
                          {assignmentRuns.map((entry) => (
                            <AssignmentRow
                              key={`${entry.course}||${entry.lecture}||${entry.kind}`}
                              entry={entry}
                            />
                          ))}
                        </div>
                      )}
                    </>
                  ) : (
                    <p className="queue-note">{none}</p>
                  )}
                </section>

                <section>
                  <div className="section-head">
                    <h2 className="section-title">
                      <Trans>Queued</Trans>
                    </h2>
                    {queue.length + waiting.length > 0 && (
                      <span className="section-count">
                        {queue.length + waiting.length} ·{' '}
                        <Trans>the runner takes these in order</Trans>
                      </span>
                    )}
                  </div>

                  {queue.length + waiting.length > 0 ? (
                    <div className="pipeline-card">
                      {queue.map((entry, i) => (
                        <ActionRow
                          key={`${entry.course}||${entry.lecture}||${entry.kind}`}
                          course={entry.course}
                          lecture={entry.lecture}
                          kind={entry.kind}
                          state="pending"
                          onActivate={
                            i < realQueue.length && canMoveToFront(i)
                              ? () => void bumpToFront(entry.course, entry.lecture, entry.kind)
                              : undefined
                          }
                          chip={
                            i === 0 ? (
                              <span className="chip">
                                <Trans>Next</Trans>
                              </span>
                            ) : entry.depth === 'audio' ? (
                              <span className="chip">
                                <Trans>Audio only</Trans>
                              </span>
                            ) : undefined
                          }
                        />
                      ))}
                      {waiting.map((w) => (
                        <ActionRow
                          key={`${w.course}||${w.lecture}||${w.kind}`}
                          course={w.course}
                          lecture={w.lecture}
                          kind={w.kind}
                          state="failed"
                          hint={notQueuedTitle(status?.errors ?? {}, w)}
                          note={
                            <RetryLine
                              retry={w.retry}
                              onCancel={() => cancelRetry(w.course, w.lecture, w.kind)}
                              onRunNow={() => runRetryNow(w.course, w.lecture, w.kind)}
                            />
                          }
                        />
                      ))}
                    </div>
                  ) : (
                    <p className="queue-note">{none}</p>
                  )}
                </section>
              </div>

              <div className="stack">
                <section>
                  <div className="section-head">
                    <h2 className="section-title">
                      <Trans>Not queued</Trans>
                    </h2>
                    {pending.length > 0 && (
                      <span className="head-actions">
                        <span className="section-count">
                          <Plural
                            value={pending.length}
                            one="# lecture has work left"
                            other="# lectures have work left"
                          />
                        </span>
                        <button className="btn btn--primary" onClick={() => void runAllNow()}>
                          <Trans>Run these now</Trans>
                        </button>
                      </span>
                    )}
                  </div>

                  {pending.length > 0 ? (
                    <>
                      <div className="pipeline-card">
                        {pending.map((item) => (
                          <ActionRow
                            key={`${item.course}||${item.lecture}||${item.kind}`}
                            course={item.course}
                            lecture={item.lecture}
                            kind={item.kind}
                            state={notQueuedState(status?.errors ?? {}, item)}
                            hint={notQueuedTitle(status?.errors ?? {}, item)}
                            onActivate={() => void runNow(item.course, item.lecture, item.kind)}
                          />
                        ))}
                      </div>
                      <p className="queue-note">
                        <Trans>These won't start until you run them.</Trans>
                      </p>
                    </>
                  ) : (
                    <p className="queue-note">{none}</p>
                  )}
                </section>
              </div>
            </div>
          )}
        </div>
      </div>
    </main>
  )
}
