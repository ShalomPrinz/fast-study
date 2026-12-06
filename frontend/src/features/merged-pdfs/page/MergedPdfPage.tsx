import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { Trans, useLingui } from '@lingui/react/macro'
import type { MergedPdf } from '@/types'
import {
  summarizeMerged,
  cancelMergedSummaryRetry,
  runMergedSummaryRetryNow,
} from '@/services/backend'
import {
  fetchMergedMarkdown,
  fetchMergedSummaryMarkdown,
  mergedPdfUrl,
  mergedSummaryPdfUrl,
} from '@/services/database'
import {
  canOpenWith,
  openMergedPdf,
  openMergedPdfWith,
  openMergedSummaryPdf,
  openMergedSummaryPdfWith,
} from '@/services/open'
import { serviceErrorText } from '@/shared/i18n/serviceErrors'
import { routeParam } from '@/shared/utils/routes'
import { courseNotFound, mergedNotFound, routeMiss } from '@/shared/utils/notFound'
import { mergedRoute } from '@/shared/utils/url'
import { inFlightKey } from '@/shared/utils/inFlightKey'
import { formatDateTime } from '@/shared/utils/format'
import { mergedClipboardText } from '@/shared/utils/aiChat'
import { toastFailure } from '@/shared/utils/failure'
import { useCourseTreeContext } from '@/shared/contexts/CourseTreeContext'
import { useRunnerStatus } from '@/shared/contexts/RunnerStatusContext'
import { useDriveEnabled } from '@/shared/contexts/SettingsContext'
import { useTimingStats } from '@/shared/hooks/useTimingStats'
import NotFoundPanel from '@/shared/components/NotFoundPanel'
import PageHeader, { PageHeaderDot } from '@/shared/components/PageHeader'
import ProgressBar from '@/shared/components/ProgressBar'
import RetryLine from '@/shared/components/RetryLine'
import ServiceError from '@/shared/components/ServiceError'
import StatusNode from '@/shared/components/StatusNode'
import Tooltip from '@/shared/components/Tooltip'
import Icon from '@/shared/components/Icon'
import PdfHero from '@/features/lectures/pdf/PdfHero'
import { cacheBustedUrl } from '@/features/lectures/pdf/pdfUrl'
import { PIPELINE } from '@/features/lectures/pipeline/pipeline'
import StudyWithAiCard, { type StudyWithAiCopy } from '@/features/lectures/study/StudyWithAiCard'
import { mergedAiPrompt } from '../mergedAiPrompt'
import { recreateMerged } from '../recreate'
import { useMergedPdfs } from '../history/useMergedPdfs'
import { summarySteps } from './summarySteps'
import '@/styles/spinner.css'
import '@/styles/panel.css'
import '@/styles/button.css'
import '@/styles/chip.css'
import '@/styles/pipeline-card.css'
import './MergedPdfPage.css'

function MergedPdfBody({ course, item }: { course: string; item: MergedPdf }) {
  const { t } = useLingui()
  const navigate = useNavigate()
  const { status } = useRunnerStatus()
  const driveEnabled = useDriveEnabled()
  const [starting, setStarting] = useState(false)
  const { name } = item

  const run =
    status?.inFlight.find(
      (e) => e.kind === 'merged_summary' && e.course === course && e.lecture === name,
    ) ?? null
  const mergeRunning = !!status?.inFlight.some(
    (e) => e.kind === 'merged' && e.course === course && e.lecture === name,
  )
  const error = status?.errors[inFlightKey(course, name, 'merged_summary')] ?? null
  const stats = useTimingStats(run?.operation ?? null, run?.size ?? 0)

  const rows = summarySteps(run, error, driveEnabled)
  // The list leads until the summary exists, and stays above the preview while a re-run is going or has failed.
  const showSteps = !item.summaryPdf || !!run || !!error
  const active = !!run || starting

  // Merges made before the Markdown snapshot existed have none to summarize; docs/MIGRATIONS.md "Merges without a Markdown snapshot".
  const blocker = active
    ? t`A summary is already being made`
    : mergeRunning
      ? t`Wait for the merge to finish`
      : !item.hasMarkdown
        ? t`This merge was made before summaries existed. Re-create it to summarize it.`
        : undefined

  async function summarize() {
    setStarting(true)
    try {
      await summarizeMerged(course, name)
    } catch (e) {
      toastFailure(e)
    } finally {
      setStarting(false)
    }
  }

  const mergedCopy: StudyWithAiCopy = {
    subtitle: (provider) => t`Click "Open chat" to study the merged summaries with ${provider}.`,
    emptySubtitle: t`Available once the merge has a Markdown snapshot.`,
    hint: t`Re-create this merge to enable this`,
    info: t`Paste the content with Ctrl+V, we already copied it for you.`,
    copied: t`Merged summaries copied — paste them in the chat with Ctrl+V.`,
    copyFailed: t`Couldn't copy the merged summaries. Try again.`,
  }
  const summaryCopy: StudyWithAiCopy = {
    subtitle: (provider) => t`Click "Open chat" to study the merge's summary with ${provider}.`,
    emptySubtitle: t`Available once the summary is generated.`,
    hint: t`Summarize the merge first`,
    info: t`Paste the summary with Ctrl+V, we already copied it for you.`,
    copied: t`Summary copied — paste it in the chat with Ctrl+V.`,
    copyFailed: t`Couldn't copy the summary. Try again.`,
  }

  const summarizeLabel = item.summaryPdf ? t`Re-summarize` : error ? t`Try again` : t`Summarize`
  const summarizeButton = (
    <Tooltip content={blocker}>
      <button
        className={`btn ${item.summaryPdf ? 'btn--secondary' : 'btn--primary'} merged-summarize`}
        disabled={!!blocker}
        onClick={() => void summarize()}
      >
        {summarizeLabel}
      </button>
    </Tooltip>
  )

  return (
    <main className="main-view main-view--page">
      <PageHeader
        eyebrow={course}
        title={item.title}
        meta={
          <>
            <span>{formatDateTime(Date.parse(item.createdAt))}</span>
            <PageHeaderDot />
            <span>{item.parts.map((p) => p.name).join(' · ')}</span>
          </>
        }
        actions={
          <Link className="btn btn--ghost merged-back" to={mergedRoute(course)}>
            <Icon icon="arrow-start" />
            <Trans>Merged summaries</Trans>
          </Link>
        }
      />
      <div className="page-body">
        <div className="page-column merged-page-column">
          <div className="merged-boxes">
            <section className="merged-box merged-box--merged">
              <div className="merged-box-head">
                <h2 className="section-title">
                  <Trans>Merged</Trans>
                </h2>
                <button
                  className="btn btn--ghost merged-recreate"
                  onClick={() => recreateMerged(navigate, course, item)}
                >
                  <Trans>Re-create</Trans>
                </button>
              </div>
              <div className="merged-preview">
                <PdfHero
                  src={cacheBustedUrl(
                    mergedPdfUrl(course, name),
                    Math.floor(Date.parse(item.createdAt) / 1000) || null,
                  )}
                  name={`${name}.pdf`}
                  onOpen={() => void openMergedPdf(course, name)}
                  hideStrip
                />
              </div>
              <div className="merged-open">
                <button
                  className="btn btn--secondary merged-open-btn"
                  onClick={() => void openMergedPdf(course, name)}
                >
                  <Trans>Open</Trans>
                </button>
                {canOpenWith() && (
                  <button
                    className="btn btn--secondary merged-open-with"
                    onClick={() => void openMergedPdfWith(course, name)}
                  >
                    <Trans>Open with…</Trans>
                  </button>
                )}
              </div>
              <div className="merged-study">
                <StudyWithAiCard
                  ready={item.hasMarkdown}
                  copy={mergedCopy}
                  collect={async () =>
                    mergedClipboardText(
                      mergedAiPrompt(),
                      course,
                      item.title,
                      await fetchMergedMarkdown(course, name),
                    )
                  }
                />
              </div>
            </section>

            <section className="merged-box merged-box--summary">
              <div className="merged-box-head">
                <h2 className="section-title">
                  <Trans>Summary</Trans>
                </h2>
                <div className="merged-box-actions">
                  {item.summaryPdf && item.summaryStale && (
                    <span className="chip chip--warn merged-summary-stale">
                      <Trans>Older than the merge</Trans>
                    </span>
                  )}
                  {summarizeButton}
                </div>
              </div>
              <div className="merged-preview">
                {item.summaryPdf && (
                  <PdfHero
                    src={cacheBustedUrl(mergedSummaryPdfUrl(course, name), item.summaryMtime)}
                    name="summary.pdf"
                    onOpen={() => void openMergedSummaryPdf(course, name)}
                    hideStrip
                  />
                )}
                {showSteps && (
                  <div
                    className={`pipeline-card merged-steps${item.summaryPdf ? ' merged-steps--over' : ''}`}
                  >
                    {rows.map(({ id, state }) => {
                      const def = PIPELINE.find((p) => p.step === id)
                      const label =
                        def && t((state === 'running' && def.runningLabel) || def.stageLabel)
                      const mine = error?.step === id && !run
                      return (
                        <div
                          key={id}
                          className={`pipeline-row${state === 'running' ? ' pipeline-row--running' : ''}`}
                          data-step={id}
                          data-status={state}
                        >
                          <StatusNode
                            state={state}
                            hint={
                              (state === 'failed' || state === 'quota') && error
                                ? serviceErrorText(error)
                                : undefined
                            }
                          />
                          <div className="pipeline-row-body">
                            <span
                              className={`merged-step-name${state === 'pending' ? ' merged-step-name--pending' : ''}`}
                            >
                              {label}
                            </span>
                            {mine && error && (
                              <>
                                <p className="merged-box-error">
                                  <ServiceError failure={error} />
                                </p>
                                {error.retry && (
                                  <RetryLine
                                    retry={error.retry}
                                    onCancel={() => cancelMergedSummaryRetry(course, name)}
                                    onRunNow={() => runMergedSummaryRetryNow(course, name)}
                                  />
                                )}
                              </>
                            )}
                            {state === 'running' && run && (
                              <ProgressBar
                                stats={stats}
                                startedAt={Date.parse(run.startedAt) || Date.now()}
                              />
                            )}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
              <div className="merged-open">
                {item.summaryPdf && (
                  <>
                    <button
                      className="btn btn--secondary merged-open-btn"
                      onClick={() => void openMergedSummaryPdf(course, name)}
                    >
                      <Trans>Open</Trans>
                    </button>
                    {canOpenWith() && (
                      <button
                        className="btn btn--secondary merged-open-with"
                        onClick={() => void openMergedSummaryPdfWith(course, name)}
                      >
                        <Trans>Open with…</Trans>
                      </button>
                    )}
                  </>
                )}
              </div>
              <div className="merged-study">
                <StudyWithAiCard
                  ready={item.summaryPdf}
                  copy={summaryCopy}
                  collect={async () =>
                    mergedClipboardText(
                      mergedAiPrompt(),
                      course,
                      item.title,
                      await fetchMergedSummaryMarkdown(course, name),
                    )
                  }
                />
              </div>
            </section>
          </div>
        </div>
      </div>
    </main>
  )
}

// One merged summary: its merged PDF and the generated summary of it, side by side.
export default function MergedPdfPage() {
  const params = useParams()
  const course = routeParam(params.course)
  const name = routeParam(params.name)
  const { courses, loaded, loadFailed } = useCourseTreeContext()
  const items = useMergedPdfs(course)

  if (!course || !name) return null
  const loading = (
    <main className="main-view">
      <div className="spinner" />
    </main>
  )
  if (!loaded) return loading
  const miss = routeMiss(courseNotFound(courses, course), loadFailed)
  if (miss) return <NotFoundPanel {...miss} />
  if (items === null) return loading
  const item = items.find((i) => i.name === name)
  if (!item) return <NotFoundPanel message={mergedNotFound(course, name)} />
  return <MergedPdfBody key={`${course}/${name}`} course={course} item={item} />
}
