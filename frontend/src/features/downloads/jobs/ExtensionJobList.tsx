import { useState } from 'react'
import EmptyCard from '@/shared/components/EmptyCard'
import Tooltip from '@/shared/components/Tooltip'
import { Link } from 'react-router-dom'
import { Trans, useLingui } from '@lingui/react/macro'
import ServiceError, { serviceErrorNode } from '@/shared/components/ServiceError'
import { toast } from '@/services/toaster'
import { useExtensionJobs } from '@/shared/contexts/DownloadJobsContext'
import type { ExtensionJob } from '@/shared/contexts/DownloadJobsContext'
import { cancelJob } from '@/services/downloadServer'
import { canReveal, canRevealPath, revealFolderFile, revealLectureFile } from '@/services/open'
import { assignmentRoute, lectureRoute } from '@/shared/utils/url'
import { useCourseTreeContext } from '@/shared/contexts/CourseTreeContext'
import { canRevealFolder, revealableFile } from './revealTarget'
import { cancelFailure } from '@/features/downloads/downloadErrors'
import { JobProgressBar } from './RecordingJobList'
import '@/styles/pipeline-card.css'
import '@/styles/source-row.css'
import '@/styles/chip.css'
import '@/styles/button.css'
import '@/features/downloads/rows/RecordingRow.css'
import './RecordingJobList.css'
import '@/features/downloads/manual/ManualDownload.css'
import './ExtensionJobList.css'

// The Extension tab's extension-started downloads, General video and lecture alike. See docs/JOBS.md §Extension jobs.
export default function ExtensionJobList({ connected }: { connected: boolean }) {
  const jobs = useExtensionJobs()
  if (!jobs.length) {
    if (!connected) return null
    return (
      <>
        <ExtensionVideosHeading />
        <section className="extension-jobs extension-jobs--empty">
          <EmptyCard icon="nav-downloads">
            <Trans>Videos you download with the extension will show here.</Trans>
          </EmptyCard>
        </section>
      </>
    )
  }
  return (
    <>
      <ExtensionVideosHeading />
      <section className="extension-jobs">
        <div className="manual-download-jobs">
          {jobs.map((entry) => (
            <ExtensionJobRow key={entry.job.id} entry={entry} />
          ))}
        </div>
      </section>
    </>
  )
}

function ExtensionVideosHeading() {
  return (
    <h2 className="section-title extension-videos">
      <Trans>Videos from the extension</Trans>
    </h2>
  )
}

function ExtensionJobRow({ entry }: { entry: ExtensionJob }) {
  const { t } = useLingui()
  const job = entry.job
  const name = entry.type === 'folder' ? entry.job.fileName : entry.job.lecture
  const subline = entry.type === 'folder' ? entry.job.folder : entry.job.course
  const assignment = entry.type === 'lecture' && entry.job.media === 'assignment'
  const running = job.status === 'queued' || job.status === 'running'
  const [cancelling, setCancelling] = useState(false)
  const { courses } = useCourseTreeContext()
  // A lecture job's file on disk now: auto-remove may have taken the video, and a revealed 404 only toasts.
  const revealFile =
    entry.type === 'lecture' && !assignment
      ? revealableFile(entry.job.course, entry.job.lecture, entry.job.kind, courses)
      : undefined

  // The row turns `cancelled` through the usual job ping; only a real refusal toasts.
  async function cancel() {
    setCancelling(true)
    try {
      await cancelJob(job.id)
    } catch (err) {
      const failure = cancelFailure(err)
      if (failure) toast('error', serviceErrorNode(failure, name))
    }
    setCancelling(false)
  }
  const failure =
    job.status === 'error' && job.message
      ? { message: job.message, code: job.code, params: job.params }
      : null
  return (
    <div
      className={[
        'recording-card',
        running && 'recording-card--downloading',
        job.status === 'done' && 'recording-card--downloaded',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <div className="recording-card-line">
        <Tooltip content={name}>
          <span className="recording-title" dir="auto">
            {name}
          </span>
        </Tooltip>
        {job.status === 'done' && (
          <div className="extension-job-actions">
            {entry.type === 'lecture' && (
              <Link
                className="btn btn--ghost"
                to={
                  assignment
                    ? assignmentRoute(entry.job.course, entry.job.lecture)
                    : lectureRoute(entry.job.course, entry.job.lecture, entry.job.kind)
                }
              >
                {assignment ? t`Open assignment` : t`Open lecture`}
              </Link>
            )}
            {entry.type === 'folder' && canRevealPath() && canRevealFolder(entry.job.folder) && (
              <button
                className="btn btn--ghost"
                onClick={() => void revealFolderFile(entry.job.folder, entry.job.fileName)}
              >
                <Trans>Open folder</Trans>
              </button>
            )}
            {entry.type === 'lecture' && revealFile && canReveal() && (
              <button
                className="btn btn--ghost"
                onClick={() =>
                  void revealLectureFile(
                    entry.job.course,
                    entry.job.lecture,
                    revealFile,
                    entry.job.kind,
                  )
                }
              >
                <Trans>Open folder</Trans>
              </button>
            )}
          </div>
        )}
        {job.status === 'queued' && (
          <span className="chip chip--neutral">
            <Trans>Queued</Trans>
          </span>
        )}
        {job.status === 'running' && (
          <span className="chip chip--accent">
            <Trans>Downloading</Trans>
          </span>
        )}
        {job.status === 'done' && (
          <span className="chip chip--ok">
            <Trans>Downloaded ✓</Trans>
          </span>
        )}
        {job.status === 'cancelled' && (
          <span className="chip chip--neutral recording-cancelled">
            <Trans>Cancelled</Trans>
          </span>
        )}
        {running && (
          <Tooltip content={cancelling ? t`Cancelling…` : undefined}>
            <button
              className="btn btn--ghost recording-download-btn"
              onClick={() => void cancel()}
              disabled={cancelling}
            >
              {cancelling ? <span className="recording-spinner" /> : t`Cancel`}
            </button>
          </Tooltip>
        )}
      </div>
      <Tooltip content={subline}>
        <div className="manual-download-url-line" dir={entry.type === 'folder' ? 'ltr' : 'auto'}>
          {subline}
        </div>
      </Tooltip>

      {running && (
        <div className="recording-progress-list">
          <JobProgressBar
            job={{
              id: job.id,
              title: name,
              stalled: job.stalled,
              source: job.source,
              status: 'running',
              startedAt: job.startedAt,
              expectedBytes: job.expectedBytes,
              operation: job.operation,
            }}
            showTitle={false}
          />
        </div>
      )}

      {job.status === 'error' && (
        <div className="manual-download-error">
          {failure ? (
            <ServiceError failure={failure} />
          ) : (
            t`Couldn't download "${name}". Try again.`
          )}
        </div>
      )}
    </div>
  )
}
