import Tooltip from '@/shared/components/Tooltip'
import RunRemainingButton from '@/features/lectures/pipeline/RunRemainingButton'
import { Fragment, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Plural, Trans, useLingui } from '@lingui/react/macro'
import { useNavigate } from 'react-router-dom'
import type { Step, FileName, MaterialInfo } from '@/types'
import { serviceErrorText } from '@/shared/i18n/serviceErrors'
import ServiceError from '@/shared/components/ServiceError'
import { deleteFile, deleteMaterial, fetchSummaryContent, fileUrl } from '@/services/database'
import { openLectureFile, openLectureFileWith, openExternalUrl } from '@/services/open'
import { cacheBustedUrl } from '@/features/lectures/pdf/pdfUrl'
import { runStep, runPipeline, runFigures, cancelRetry, runRetryNow } from '@/services/backend'
import { useRemoteInflightState } from '@/features/lectures/pipeline/useRemoteInflightState'
import { useCompactHeaderActions } from './useCompactHeaderActions'
import { useLectureRoute } from '@/features/lectures/navigation/useLectureRoute'
import { useRunnerStatus } from '@/shared/contexts/RunnerStatusContext'
import { useCourseTreeContext } from '@/shared/contexts/CourseTreeContext'
import { useDriveEnabled } from '@/shared/contexts/SettingsContext'
import { visiblePipeline, stepPosition, STEP_FILE } from '@/features/lectures/pipeline/pipeline'
import { kindQuery } from '@/shared/utils/url'
import { FileSize } from '@/shared/components/FileSize'
import { formatDuration } from '@/shared/utils/format'
import { toastInitResult } from '@/services/toaster'
import { toastFailure } from '@/shared/utils/failure'
import PdfWarningBadge from '@/shared/components/PdfWarningBadge'
import { driveBadge, pdfBadge } from '@/features/lectures/pdf/pdfBadge'
import { stageControl, stepState } from '@/features/lectures/pipeline/stepState'
import { claimStart } from '@/features/lectures/pipeline/startGuard'
import { useSupportedMaterials } from '@/shared/contexts/SupportedMaterialsContext'
import { attachedMaterials, displayName } from '@/shared/utils/materials'
import PdfHero from '@/features/lectures/pdf/PdfHero'
import PipelineStepsModal from '@/features/lectures/pipeline/PipelineStepsModal'
import MaterialChip from '@/features/lectures/materials/MaterialChip'
import { clipboardText } from '@/shared/utils/aiChat'
import { materialIndicator } from '@/features/lectures/materials/materialIndicator'
import { canRunRemaining } from '@/features/lectures/pipeline/canRunRemaining'
import {
  filesComplete,
  showsPdfHero,
  markRemoved,
  skippedStage,
  stagePrereqMet,
  summarizedFromMaterials,
} from '@/shared/utils/lectureProgress'
import { lectureNotFound, routeMiss } from '@/shared/utils/notFound'
import NotFoundPanel from '@/shared/components/NotFoundPanel'
import FiguresWarning from '@/features/lectures/pdf/FiguresWarning'
import { figuresWarning } from '@/features/lectures/pdf/figuresView'
import RenamableTitle from '@/features/lectures/rename/RenamableTitle'
import StudyDoneButton from '@/features/lectures/study/StudyDoneButton'
import ConfirmModal from '@/shared/components/ConfirmModal'
import StudyWithAiCard, { type StudyWithAiCopy } from '@/features/lectures/study/StudyWithAiCard'
import PageHeader, { PageHeaderDot } from '@/shared/components/PageHeader'
import ProgressBar from '@/shared/components/ProgressBar'
import RetryLine from '@/shared/components/RetryLine'
import StatusNode from '@/shared/components/StatusNode'
import Icon from '@/shared/components/Icon'
import type { IconName } from '@/shared/components/Icon'
import LectureActionsMenu from './LectureActionsMenu'
import type { LectureAction } from './LectureActionsMenu'
import '@/styles/spinner.css'
import '@/styles/panel.css'
import '@/styles/modal.css'
import '@/styles/button.css'
import '@/styles/chip.css'
import '@/styles/pipeline-card.css'
import '@/styles/ai-split.css'
import { prefillAddFiles } from '@/features/downloads/manual/prefillAddFiles'
import { ROUTES } from '@/shared/utils/routes'
import './MainView.css'

interface RotateTarget {
  file: FileName
  step: Step
  toDelete: FileName[]
}

// A header action in both of its shapes: an icon-and-label button on the wide layout's own row, and
// a label-only item in the ⋮ menu, which ignores the icon.
interface HeaderAction extends LectureAction {
  icon: IconName
}

// The chip on the Summary row: how the lecture's materials relate to the summary it will produce.
function MaterialIndicator({
  materials,
  summaryExists,
  summaryMtime,
  summaryMaterials,
}: {
  materials: MaterialInfo[]
  summaryExists: boolean
  summaryMtime: number | null
  summaryMaterials: string[] | null
}) {
  const supported = useSupportedMaterials()
  const indicator = materialIndicator(
    materials,
    summaryExists,
    summaryMtime,
    summaryMaterials,
    supported,
  )
  if (!indicator) return null

  return (
    <Tooltip content={indicator.text}>
      <span className={`chip material-indicator ${indicator.cls}`}>
        <span className="material-indicator-text">{indicator.text}</span>
      </span>
    </Tooltip>
  )
}

export default function MainView() {
  const { t } = useLingui()
  const {
    course,
    lecture,
    kind,
    files: onDisk,
    materials,
    summaryMaterials,
    transcribePartial,
    removed,
    done,
    figuresPending,
    sourceAudio,
  } = useLectureRoute()
  const hasSourceAudio = !!sourceAudio
  const supported = useSupportedMaterials()
  // Only what Summarize would send counts toward the materials-only rule and the ETA.
  const attached = attachedMaterials(materials, supported)
  // Every rule reads removed files as present; `onDisk` is only for what can be deleted.
  const files = onDisk && markRemoved(onDisk, removed)
  const { courses, loaded, loadFailed, refreshCourses } = useCourseTreeContext()
  const driveEnabled = useDriveEnabled()
  const compactActions = useCompactHeaderActions()
  const navigate = useNavigate()
  const [rotateTarget, setRotateTarget] = useState<RotateTarget | null>(null)
  const [materialToDelete, setMaterialToDelete] = useState<string | null>(null)
  // Reset on every lecture change (MainView stays mounted across navigation) so each visit starts closed.
  const [stepsOpen, setStepsOpen] = useState(false)
  const routeKey = `${course}/${lecture}/${kind ?? ''}`
  const [seenRoute, setSeenRoute] = useState(routeKey)
  if (seenRoute !== routeKey) {
    setSeenRoute(routeKey)
    setStepsOpen(false)
  }

  const { isInFlight, getInFlight, getError, getFiguresError, markStarted } = useRunnerStatus()
  // Route keys with a run click awaiting its answer, so a second click on the same lecture cannot start a refused duplicate.
  const starting = useRef<Set<string>>(new Set())
  const inflight = isInFlight(course, lecture, kind)
  const inflightStep = getInFlight(course, lecture, kind)?.step ?? null
  const figuresError = getFiguresError(course, lecture, kind)
  const lectureError = getError(course, lecture, kind)
  const remote = useRemoteInflightState({
    course,
    lecture,
    kind,
    files,
    materials: attached,
    sourceAudio,
    transcribePartial,
  })

  if (!course || !lecture) return null

  if (!loaded) {
    return (
      <main className="main-view">
        <div className="spinner" />
      </main>
    )
  }

  const miss = routeMiss(lectureNotFound(courses, course, lecture, kind), loadFailed)
  if (miss) return <NotFoundPanel {...miss} />

  // The tree has this lecture, so files is set; the guard is for the type only.
  if (!files || !onDisk) return null

  const stages = visiblePipeline(driveEnabled, files, hasSourceAudio)
  // A materials-only lecture's skipped stages are left out of every count and step number.
  const counted = stages.filter(({ file }) => !skippedStage(file, files, attached, hasSourceAudio))
  const runningFile = remote ? STEP_FILE[remote.step] : null
  const hasAnyStepFile = stages.some(({ file, step }) => step && files[file].exists)
  const pdfExists = files['summary.pdf'].exists
  const pdfUploaded = files['drive_url.txt'].exists
  const summaryExists = files['summary.md'].exists
  const hasActions = canRunRemaining(files, materials, driveEnabled, supported, hasSourceAudio)
  const complete = filesComplete(files, driveEnabled)
  // An outside rotate drops `complete`; close the modal so it never reopens by itself.
  if (!complete && stepsOpen) setStepsOpen(false)

  const summaryMtime = files['summary.md'].mtime
  const stageCount = counted.length
  const doneCount = counted.filter(({ file }) => files[file].exists).length
  const videoDuration = files['video.mp4'].duration

  // Runs the step without taking the start guard; the caller holds it.
  async function startStep(step: Step) {
    // A refused step refreshes too: it was refused over state the tree may be showing stale.
    try {
      const result = await runStep(course, lecture, step, kind)
      toastInitResult(result, { busy: t`Step already running` })
      if (result.status === 'started') markStarted(course, lecture, kind)
    } catch (e) {
      toastFailure(e)
    }
    refreshCourses()
  }

  async function handleStep(step: Step) {
    if (!claimStart(starting.current, routeKey)) return
    try {
      await startStep(step)
    } finally {
      starting.current.delete(routeKey)
    }
  }

  // A failed retry leaves the warning up and says nothing more: the record it writes is the answer.
  async function handleRetryFigures() {
    try {
      const result = await runFigures(course, lecture, kind)
      toastInitResult(result, { busy: t`Step already running` })
      if (result.status === 'started') markStarted(course, lecture, kind)
    } catch (e) {
      toastFailure(e)
    }
    refreshCourses()
  }

  // Holds the start guard across the delete and the step, so the files never go without a run.
  async function handleRotate(step: Step, filesToDelete: FileName[]) {
    if (!claimStart(starting.current, routeKey)) return
    try {
      try {
        await Promise.all(filesToDelete.map((file) => deleteFile(course, lecture, file, kind)))
      } catch (e) {
        // Re-running over a file we failed to delete would fail the same way; the refresh shows
        // which of the others did go.
        toastFailure(e)
        refreshCourses()
        return
      }
      refreshCourses()
      await startStep(step)
    } finally {
      starting.current.delete(routeKey)
    }
  }

  async function handleRunRemaining() {
    if (!claimStart(starting.current, routeKey)) return
    try {
      const result = await runPipeline(course, lecture, kind)
      toastInitResult(result, { busy: t`Pipeline already running` })
      if (result.status === 'started') markStarted(course, lecture, kind)
    } catch (e) {
      toastFailure(e)
    } finally {
      starting.current.delete(routeKey)
    }
    refreshCourses()
  }

  function openRotateModal(file: FileName, step: Step) {
    const idx = stages.findIndex((p) => p.file === file)
    const toDelete = stages
      .slice(idx)
      .map((p) => p.file)
      .filter((f) => onDisk![f].exists)
    setRotateTarget({ file, step, toDelete })
  }

  function deleteLabel(name: string): string {
    const m = materials.find((x) => x.name === name)
    return m ? displayName(m) : name
  }

  const deleteName = materialToDelete ? deleteLabel(materialToDelete) : ''

  async function confirmDeleteMaterial(name: string) {
    setMaterialToDelete(null)
    try {
      await deleteMaterial(course, lecture, name, kind)
    } catch (e) {
      toastFailure(e)
    }
    refreshCourses()
  }

  const figures = figuresWarning({ pending: figuresPending, complete, stepsOpen, inflightStep })
  const figuresLine = (inRow: boolean) =>
    figures && (
      <FiguresWarning
        view={inRow ? { ...figures, placement: 'row' } : figures}
        error={figuresError}
        onRetry={handleRetryFigures}
        onCancelRetry={() => cancelRetry(course, lecture, kind)}
        onRunRetryNow={() => runRetryNow(course, lecture, kind)}
      />
    )

  const stepRows = (
    <>
      {stages.map((stage) => {
        const { file, step, stageLabel, runningLabel, actionLabel } = stage
        const exists = files[file].exists
        const isRunning = runningFile === file
        const skipped = skippedStage(file, files, attached, hasSourceAudio)
        const isRemoved = (removed as FileName[]).includes(file)
        const state = stepState(isRemoved, exists, isRunning, step, lectureError)
        const prereqMet = stagePrereqMet(stage, files, attached, hasSourceAudio)
        const control = stageControl({
          removed: isRemoved,
          exists,
          running: isRunning,
          skipped,
          hasStep: !!step,
          canRotate: hasAnyStepFile,
        })
        // A step whose input was removed cannot run again until a new video arrives.
        const input = stage.prereq
        const inputRemoved =
          input && (removed as FileName[]).includes(input) ? t`${input} was removed` : undefined
        const isResumeTranscribe =
          file === 'transcript.txt' && !exists && files['transcript.partial.txt'].exists
        const buttonLabel = isResumeTranscribe
          ? t`Continue transcription`
          : actionLabel && t(actionLabel)

        const size = files[file].size
        const subtitle: number | null =
          !isRunning && exists && !isRemoved && size !== null ? size : null

        return (
          <div
            key={file}
            className={`pipeline-row${isRunning ? ' pipeline-row--running' : ''}${isRemoved ? ' pipeline-row--removed' : ''}`}
            data-testid={step ? 'step-status' : undefined}
            data-step={step}
            data-status={step ? state : undefined}
          >
            <StatusNode
              state={state}
              hint={
                (state === 'failed' || state === 'quota') && lectureError
                  ? serviceErrorText(lectureError)
                  : undefined
              }
            />
            <div className="pipeline-row-body">
              <div className="pipeline-stage-line">
                <span
                  className={`pipeline-stage${(exists && !isRemoved) || isRunning ? '' : ' pipeline-stage--pending'}`}
                >
                  {isRunning && runningLabel ? t(runningLabel) : t(stageLabel)}
                </span>
                {file === 'summary.md' && (
                  <MaterialIndicator
                    materials={materials}
                    summaryExists={summaryExists}
                    summaryMtime={summaryMtime}
                    summaryMaterials={summaryMaterials}
                  />
                )}
                {file === 'summary.pdf' && <PdfWarningBadge badge={pdfBadge(files)} />}
                {file === 'drive_url.txt' && <PdfWarningBadge badge={driveBadge(files)} />}
              </div>
              {file === 'summary.md' &&
                summarizedFromMaterials(files, attached, hasSourceAudio) && (
                  <p className="pipeline-materials-note">
                    <Trans>summarized from materials only</Trans>
                  </p>
                )}
              <p className="pipeline-file">
                {file}
                {subtitle !== null && (
                  <>
                    {' · '}
                    <FileSize bytes={subtitle} />
                  </>
                )}
              </p>
              {file === 'summary.md' && figures?.inRow && figuresLine(true)}
              {!exists &&
                !isRunning &&
                step &&
                lectureError?.step === step &&
                lectureError.retry && (
                  <RetryLine
                    retry={lectureError.retry}
                    onCancel={() => cancelRetry(course, lecture, kind)}
                    onRunNow={() => runRetryNow(course, lecture, kind)}
                  />
                )}
              {isRunning && remote && (
                <ProgressBar
                  stats={remote.timingStats}
                  startedAt={remote.startedAt}
                  completedFraction={remote.completedFraction}
                  className="pipeline-progress"
                />
              )}
            </div>
            {control === 'removed' && (
              <span className="pipeline-missing pipeline-removed">
                <Trans>Removed</Trans>
              </span>
            )}
            {file === 'drive_url.txt' &&
              step &&
              driveEnabled &&
              driveBadge(files) &&
              !isRunning && (
                <Tooltip content={inflight ? t`Step already running` : undefined}>
                  <button
                    className="btn btn--ghost"
                    onClick={() => handleStep(step)}
                    disabled={inflight}
                  >
                    <Trans>Upload again</Trans>
                  </button>
                </Tooltip>
              )}
            {control === 'rotate' && step && (
              <Tooltip
                content={inputRemoved ?? (inflight ? t`Step already running` : t`Rotate ${file}`)}
              >
                <button
                  className="pipeline-icon-btn"
                  aria-label={t`Rotate ${file}`}
                  onClick={() => openRotateModal(file, step)}
                  disabled={inflight || !!inputRemoved}
                >
                  <Icon icon="rotate" />
                </button>
              </Tooltip>
            )}
            {control === 'skipped' && (
              <span className="pipeline-missing pipeline-skipped">
                <Trans>skipped (no video)</Trans>
              </span>
            )}
            {control === 'run' && step && (
              <Tooltip
                content={
                  inputRemoved ??
                  (prereqMet
                    ? inflight
                      ? t`Step already running`
                      : undefined
                    : t`Create ${input} first`)
                }
              >
                <button
                  className="btn btn--ghost"
                  onClick={() => handleStep(step)}
                  disabled={inflight || !prereqMet || !!inputRemoved}
                >
                  {buttonLabel}
                </button>
              </Tooltip>
            )}
            {control === 'not-provided' && (
              <span className="pipeline-missing">
                <Trans>not provided</Trans>
              </span>
            )}
          </div>
        )
      })}
    </>
  )

  const errorBlock = lectureError && (
    <div className="lecture-error" role="alert" data-testid="lecture-error">
      <strong>
        <Trans>Last error:</Trans>
      </strong>{' '}
      <span data-testid="lecture-error-message">
        <ServiceError failure={lectureError} />
      </span>
    </div>
  )

  const aiCopy: StudyWithAiCopy = {
    subtitle: (provider) => t`Click "Open chat" to study this lecture with ${provider}.`,
    emptySubtitle: t`Available once the summary is generated.`,
    hint: t`Generate the summary first`,
    info: t`Paste the lecture content with Ctrl+V, we already copied it for you.`,
    copied: t`Summary copied — paste it in the chat with Ctrl+V.`,
    copyFailed: t`Couldn't copy the summary. Try again.`,
  }

  async function collectAiText(): Promise<string> {
    const { content } = await fetchSummaryContent(course, lecture, kind)
    const prompt = t`I want to study this lecture in depth, and soon I'll ask you specific questions about it. Its summary is below.

To start, reply with a single sentence — "What do you want to learn first?" — followed by a numbered list of 4–6 topics from the lecture to choose from.`
    return clipboardText(prompt, course, lecture, content)
  }

  function confirmRotate() {
    if (!rotateTarget) return
    const { step, toDelete } = rotateTarget
    setRotateTarget(null)
    // The rotate leaves the lecture incomplete, so the page shows the running step itself.
    setStepsOpen(false)
    handleRotate(step, toDelete)
  }

  function runningStateText(entry: (typeof stages)[number]): string {
    const stage = t(entry.runningLabel ?? entry.stageLabel)
    const position = entry.step && stepPosition(counted, entry.step)
    if (!position) return stage
    const { number: stepNumber, count: stepCount } = position
    return t`${stage} · step ${stepNumber} of ${stepCount}`
  }

  // The header's state line covers the two states worth calling out — running, and finished. An
  // idle half-done lecture says nothing here; the card's own caption already counts its stages.
  const runningEntry = remote ? stages.find((p) => p.step === remote.step) : undefined
  const stateItem = runningEntry ? (
    <span className="page-header-state page-header-state--running">
      <span className="page-header-state-dot" />
      {runningStateText(runningEntry)}
    </span>
  ) : complete ? (
    <span className="page-header-state page-header-state--done">
      <span className="page-header-state-dot" />
      <Trans>Complete</Trans>
    </span>
  ) : null

  const metaItems: ReactNode[] = [
    stateItem,
    videoDuration !== undefined ? <span>{t`${formatDuration(videoDuration)} video`}</span> : null,
    materials.length > 0 ? (
      <span>
        <Plural value={materials.length} one="# material" other="# materials" />
      </span>
    ) : null,
  ].filter((item) => item !== null)

  // One list, two shapes: the wide layout spreads it across a row of its own under the title, the
  // narrow one folds it into the ⋮ menu. Each entry appears only once its file exists.
  const headerActions: HeaderAction[] = [
    summaryExists && {
      icon: 'edit' as const,
      label: t`Edit summary`,
      onClick: () => navigate({ pathname: 'edit', search: kindQuery(kind) }),
    },
    pdfExists && {
      icon: 'document' as const,
      label: t`Open PDF`,
      onClick: () => openLectureFile(course, lecture, 'summary.pdf', kind),
      testId: 'open-pdf',
    },
    pdfUploaded && {
      icon: 'cloud' as const,
      label: t`Open in Drive`,
      onClick: () => openExternalUrl(files!['drive_url.txt'].url),
    },
    {
      icon: 'file' as const,
      label: t`Add files…`,
      onClick: () => {
        prefillAddFiles(course, lecture, kind ?? 'lecture')
        navigate(ROUTES.downloads)
      },
      testId: 'add-files',
    },
  ].filter(Boolean) as HeaderAction[]

  return (
    <main
      className="main-view main-view--page"
      data-testid="lecture-view"
      data-course={course}
      data-lecture={lecture}
      data-kind={kind}
    >
      <PageHeader
        eyebrow={course}
        title={
          <RenamableTitle
            key={`${course}/${lecture}/${kind}`}
            course={course}
            lecture={lecture}
            kind={kind}
          />
        }
        meta={metaItems.map((item, i) => (
          <Fragment key={i}>
            {i > 0 && <PageHeaderDot />}
            {item}
          </Fragment>
        ))}
        actions={
          <>
            {compactActions && <LectureActionsMenu actions={headerActions} />}
            <StudyDoneButton
              key={`${course}/${lecture}/${kind}`}
              course={course}
              lecture={lecture}
              kind={kind}
              done={done}
            />
            {hasActions && <RunRemainingButton inflight={inflight} onClick={handleRunRemaining} />}
          </>
        }
        secondaryActions={
          !compactActions && headerActions.length > 0
            ? headerActions.map(({ label, icon, onClick, testId }) => (
                <button
                  key={label}
                  className="btn btn--ghost header-action"
                  onClick={onClick}
                  data-testid={testId}
                >
                  <Icon icon={icon} />
                  {label}
                </button>
              ))
            : null
        }
      />

      <div className="page-body ai-split-body lecture-page-body">
        <div className="page-column lecture-page ai-split-page">
          <div className="lecture-split ai-split">
            <div className="section-head lecture-split-head">
              <h2 className="section-title lecture-head-title">
                <Trans>Pipeline</Trans>
              </h2>
              <span className="section-count">{t`${doneCount} of ${stageCount} complete`}</span>
            </div>

            <div className="lecture-split-steps">
              {figures?.placement === 'banner' && figuresLine(false)}
              <div className="pipeline-card lecture-pipeline">
                {complete ? (
                  <div
                    className="pipeline-row pipeline-collapsed"
                    data-testid="pipeline-collapsed"
                    onClick={() => setStepsOpen(true)}
                  >
                    <StatusNode state="done" />
                    <div className="pipeline-row-body">
                      <div className="pipeline-stage-line">
                        <span className="pipeline-stage">
                          <Trans>Summary ready</Trans>
                        </span>
                      </div>
                      <p className="pipeline-file">
                        <Plural value={stageCount} one="# step" other="# steps" />
                      </p>
                    </div>
                    <Tooltip content={t`Show steps`}>
                      <button
                        className="pipeline-icon-btn"
                        aria-label={t`Show steps`}
                        data-testid="pipeline-steps-open"
                        onClick={(e) => {
                          e.stopPropagation()
                          setStepsOpen(true)
                        }}
                      >
                        <Icon icon="info" />
                      </button>
                    </Tooltip>
                  </div>
                ) : (
                  stepRows
                )}
              </div>
            </div>

            {showsPdfHero(files, driveEnabled) && (
              <div className="lecture-split-pdf">
                <PdfHero
                  src={cacheBustedUrl(
                    fileUrl(course, lecture, 'summary.pdf', kind),
                    files['summary.pdf'].mtime,
                  )}
                  name="summary.pdf"
                  onOpen={() => openLectureFile(course, lecture, 'summary.pdf', kind)}
                  onOpenWith={() => openLectureFileWith(course, lecture, 'summary.pdf', kind)}
                />
              </div>
            )}

            {!stepsOpen && lectureError && <div className="lecture-split-error">{errorBlock}</div>}

            <div className="lecture-split-ai ai-split-card">
              <StudyWithAiCard ready={summaryExists} copy={aiCopy} collect={collectAiText} />
            </div>
          </div>

          {materials.length > 0 && (
            <>
              <div className="section-head section-head--materials">
                <h2 className="section-title">
                  <Trans>Materials</Trans>
                </h2>
              </div>
              <div className="material-chips">
                {materials.map((m) => (
                  <MaterialChip
                    key={m.name}
                    course={course}
                    lecture={lecture}
                    kind={kind}
                    material={m}
                    inflight={inflight}
                    onDelete={setMaterialToDelete}
                  />
                ))}
              </div>
            </>
          )}
        </div>
      </div>

      {complete && stepsOpen && (
        <PipelineStepsModal onClose={() => setStepsOpen(false)} closeOnEscape={!rotateTarget}>
          {stepRows}
          {errorBlock}
        </PipelineStepsModal>
      )}

      {rotateTarget && (
        <ConfirmModal
          message={t`The following files will be deleted:`}
          postMessage={t`Then ${rotateTarget.file} will be regenerated.`}
          detail={
            <ul className="modal-file-list">
              {rotateTarget.toDelete.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          }
          onConfirm={confirmRotate}
          onCancel={() => setRotateTarget(null)}
        />
      )}

      {materialToDelete && (
        <ConfirmModal
          message={t`${deleteName} will be deleted.`}
          postMessage={t`The other materials keep their names.`}
          onConfirm={() => confirmDeleteMaterial(materialToDelete)}
          onCancel={() => setMaterialToDelete(null)}
        />
      )}
    </main>
  )
}
