import { Link } from 'react-router-dom'
import { Trans, useLingui } from '@lingui/react/macro'
import type { Lecture, Selected, SummaryTry } from '@/types'
import { summaryTryPdfUrl } from '@/services/backend'
import { useRunnerStatus } from '@/shared/contexts/RunnerStatusContext'
import { useTimingStats } from '@/shared/hooks/useTimingStats'
import { lectureRoute } from '@/shared/utils/url'
import Icon from '@/shared/components/Icon'
import ProgressBar from '@/shared/components/ProgressBar'
import ServiceError from '@/shared/components/ServiceError'
import Tooltip from '@/shared/components/Tooltip'
import MarkdownEditor from '@/features/lectures/editor/MarkdownEditor'
import PdfViewer from '@/features/lectures/pdf/PdfViewer'
import { summarizeStage } from './tryLecture'
import { useSummaryTry } from './useSummaryTry'
import '@/styles/button.css'
import '@/styles/lecture-error.css'
import '@/styles/settings-form.css'
import './TryRun.css'

// The test summary of the chosen lecture: start, progress, the text to read, and what becomes of it.
export default function TryRun({
  target,
  lecture,
  onStart,
}: {
  target: Selected
  lecture: Lecture
  onStart: () => void
}) {
  const { t } = useLingui()
  const { isInFlight } = useRunnerStatus()
  const run = useSummaryTry(target)
  const stage = summarizeStage(lecture)
  const status = run.result?.status ?? 'none'
  const { state: replacing, error: replaceError } = run.replace

  function start() {
    onStart()
    void run.start()
  }

  if (status === 'running') {
    return (
      <div className="try-running" data-try="running">
        <TryProgress stage={stage} startedAt={run.result?.started_at ?? null} />
        <div>
          <Tooltip content={run.busy ? t`Canceling…` : undefined}>
            <button
              type="button"
              className="btn btn--ghost try-cancel"
              disabled={run.busy}
              onClick={() => void run.drop()}
            >
              <Trans>Cancel</Trans>
            </button>
          </Tooltip>
        </div>
      </div>
    )
  }

  if (status === 'done' && run.result) {
    const lectureBusy = isInFlight(target.course, target.lecture, target.kind)
    const waiting =
      replacing === 'storing'
        ? t`Replacing the summary…`
        : lectureBusy
          ? t`Step already running`
          : run.busy
            ? t`One moment…`
            : undefined
    return (
      <div className="try-done" data-try="done">
        <TryResult result={run.result} target={target} />
        {replacing === 'failed' && replaceError && (
          <div className="lecture-error try-replace-error" role="alert">
            <ServiceError failure={replaceError} />
          </div>
        )}
        <div className="try-actions">
          <Tooltip content={waiting}>
            <button
              type="button"
              className="btn btn--primary try-replace"
              disabled={!!waiting}
              onClick={() => void run.take()}
            >
              {stage?.done ? (
                <Trans>Replace the current summary</Trans>
              ) : (
                <Trans>Save as the lecture's summary</Trans>
              )}
            </button>
          </Tooltip>
          <Tooltip content={waiting}>
            <button
              type="button"
              className="btn btn--secondary try-keep"
              disabled={!!waiting}
              onClick={() => void run.drop()}
            >
              {stage?.done ? <Trans>Keep the current one</Trans> : <Trans>Delete the test</Trans>}
            </button>
          </Tooltip>
          <Tooltip content={waiting}>
            <button
              type="button"
              className="btn btn--ghost try-again"
              disabled={!!waiting}
              onClick={start}
            >
              <Trans>Retry</Trans>
            </button>
          </Tooltip>
        </div>
      </div>
    )
  }

  return (
    <div className="try-start" data-try={status}>
      {replacing === 'stored' && (
        <p className="try-stored" role="status">
          <Icon icon="check" />
          <span>
            <Trans>This is now the lecture's summary.</Trans>{' '}
            <Link to={lectureRoute(target.course, target.lecture, target.kind)}>
              <Trans>Open the lecture</Trans>
            </Link>
          </span>
        </p>
      )}
      {status === 'error' && run.result?.error && (
        <div className="lecture-error try-error" role="alert">
          <strong>
            <Trans>Last error:</Trans>
          </strong>{' '}
          <ServiceError failure={run.result.error} />
        </div>
      )}
      <div>
        <Tooltip content={run.busy ? t`One moment…` : undefined}>
          <button
            type="button"
            className="btn btn--primary try-create"
            disabled={run.busy}
            onClick={start}
          >
            {status === 'error' ? <Trans>Retry</Trans> : <Trans>Create a test summary</Trans>}
          </button>
        </Tooltip>
      </div>
    </div>
  )
}

function TryProgress({
  stage,
  startedAt,
}: {
  stage: ReturnType<typeof summarizeStage>
  startedAt: string | null
}) {
  const stats = useTimingStats(stage?.timing?.operation ?? null, stage?.timing?.bytes ?? 0)
  return (
    <div role="status">
      <p className="try-running-title">
        <Trans>Writing a test summary</Trans>
      </p>
      <ProgressBar stats={stats} startedAt={startedAt ? Date.parse(startedAt) : Date.now()} />
    </div>
  )
}

function TryResult({ result, target }: { result: SummaryTry; target: Selected }) {
  const { t } = useLingui()
  const content = result.content ?? ''
  return (
    <>
      {!result.has_pdf && (
        <p className="settings-hint try-no-pdf">
          <Trans>We couldn't create a PDF, so this is the summary's text.</Trans>
        </p>
      )}
      <div className="try-result" role="region" aria-label={t`Test summary`}>
        {result.has_pdf ? (
          // Every try answers at one address, so the text is what tells two apart.
          <PdfViewer
            key={content}
            url={summaryTryPdfUrl(target.course, target.lecture, target.kind)}
            show
            generating={false}
            label={t`Test summary`}
            fitWidth
          />
        ) : (
          <MarkdownEditor key={content} value={content} />
        )}
      </div>
    </>
  )
}
