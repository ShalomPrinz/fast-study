import { useEffect, useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import type { WireInFlight, WireStatus } from '@/services/connection'
import type { WireJob } from '@/services/downloads'
import type { UploadEntry } from '@/services/upload'
import { formatBytes, formatElapsed, stepLabel } from './stepLabels'

interface Props {
  // Null while the gateway answers but the backend's status does not.
  status: WireStatus | null
  // Lecture downloads to list, from `visibleJobs`.
  downloads: WireJob[]
  // This phone's uploads, newest first.
  uploads: UploadEntry[]
  onCancelUpload(id: string): void
  onPickFiles(): void
  onUnpair(): void
}

// The upload refusals worth their own sentence (docs/ERROR-CODES.md); anything else reads generic.
const UPLOAD_FAILURES: Record<string, MessageDescriptor> = {
  file_locked: msg`A file of this lecture is open on the computer. Close it and send again.`,
  name_reserved: msg`This name is reserved on the computer. Send it under another name.`,
  course_not_found: msg`The course is gone from the computer.`,
  material_type_unsupported: msg`FastStudy doesn't take one of these file types.`,
  gateway_offline: msg`The computer stopped answering.`,
}

// The phone's own clock, ticking each second while something runs: rendering, not a request.
function useNow(ticking: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!ticking) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [ticking])
  return now
}

function InFlightRow({ entry, now }: { entry: WireInFlight; now: number }) {
  const { t } = useLingui()
  const label = stepLabel(entry.step)
  const started = Date.parse(entry.started_at)
  return (
    <li className="job">
      <span className="job__course">{entry.course}</span>
      <span className="job__lecture">{entry.lecture}</span>
      <span className="job__meta">
        <span className="chip">{label ? t(label) : entry.step}</span>
        {Number.isFinite(started) && (
          <span className="job__elapsed">{formatElapsed(now - started)}</span>
        )}
      </span>
    </li>
  )
}

function DownloadRow({ job, now }: { job: WireJob; now: number }) {
  const chip =
    job.status === 'queued' ? (
      <span className="chip">
        <Trans>Waiting to download</Trans>
      </span>
    ) : job.status === 'running' ? (
      <span className="chip">
        {job.stalled ? <Trans>Download stalled</Trans> : <Trans>Downloading</Trans>}
      </span>
    ) : job.status === 'done' ? (
      <span className="chip chip--ok">
        <Trans>Downloaded</Trans>
      </span>
    ) : job.status === 'error' ? (
      <span className="chip chip--danger">
        <Trans>Download failed</Trans>
      </span>
    ) : (
      <span className="chip">
        <Trans>Download cancelled</Trans>
      </span>
    )
  return (
    <li className="job">
      <span className="job__course">{job.course}</span>
      <span className="job__lecture">{job.lecture}</span>
      <span className="job__meta">
        {chip}
        {job.status === 'running' && job.startedAt !== null && (
          <span className="job__elapsed">{formatElapsed(now - job.startedAt)}</span>
        )}
      </span>
    </li>
  )
}

function UploadRow({ entry, onCancel }: { entry: UploadEntry; onCancel(): void }) {
  const { t } = useLingui()
  const { course, lecture } = entry.target
  const share = entry.total ? Math.min(1, entry.sent / entry.total) : null
  const percent = share === null ? 0 : Math.floor(share * 100)
  return (
    <li className="job">
      <span className="job__course">{course}</span>
      <span className="job__lecture">{lecture}</span>
      <span className="job__meta">
        {entry.status === 'uploading' && (
          <span className="chip">
            {share === null ? <Trans>Uploading</Trans> : <Trans>Uploading {percent}%</Trans>}
          </span>
        )}
        {entry.status === 'uploading' && share === null && entry.sent > 0 && (
          <span className="job__elapsed">{formatBytes(entry.sent)}</span>
        )}
        {entry.status === 'done' && (
          <span className="chip chip--ok">
            <Trans>Uploaded</Trans>
          </span>
        )}
        {entry.status === 'failed' && (
          <span className="chip chip--danger">
            <Trans>Upload failed</Trans>
          </span>
        )}
        {entry.status === 'cancelled' && (
          <span className="chip">
            <Trans>Upload cancelled</Trans>
          </span>
        )}
      </span>
      {entry.status === 'uploading' && share !== null && (
        <div
          className="progress__track"
          role="progressbar"
          aria-label={t`Upload progress`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
        >
          <div className="progress__fill" style={{ inlineSize: `${share * 100}%` }} />
        </div>
      )}
      {entry.status === 'failed' && (
        <span className="screen__hint">
          {t(
            entry.code && Object.hasOwn(UPLOAD_FAILURES, entry.code)
              ? UPLOAD_FAILURES[entry.code]
              : msg`The upload didn't finish. Send the files again.`,
          )}
        </span>
      )}
      {entry.status === 'uploading' && (
        <button type="button" className="button button--quiet" onClick={onCancel}>
          <Trans>Cancel upload</Trans>
        </button>
      )}
    </li>
  )
}

function RunStatus({ status, now }: { status: WireStatus; now: number }) {
  const { t } = useLingui()
  const { running, done, total } = status.runner
  const inFlight = status.in_flight
  const queued = status.queue.length
  return (
    <>
      {running && total > 0 && (
        <div className="progress">
          <span className="progress__label">
            <Trans>
              {done} of {total} done
            </Trans>
          </span>
          <div
            className="progress__track"
            role="progressbar"
            aria-label={t`Run progress`}
            aria-valuemin={0}
            aria-valuemax={total}
            aria-valuenow={done}
          >
            <div className="progress__fill" style={{ inlineSize: `${(done / total) * 100}%` }} />
          </div>
        </div>
      )}

      {inFlight.length > 0 ? (
        <ul className="jobs">
          {inFlight.map((entry) => (
            <InFlightRow
              key={`${entry.course}|${entry.lecture}|${entry.kind}|${entry.file ?? ''}`}
              entry={entry}
              now={now}
            />
          ))}
        </ul>
      ) : (
        <p className="screen__lead">
          <Trans>No lectures in progress</Trans>
        </p>
      )}

      {queued > 0 && (
        <p className="screen__hint">
          <Trans>Queued: {queued}</Trans>
        </p>
      )}
    </>
  )
}

export default function StatusScreen({
  status,
  downloads,
  uploads,
  onCancelUpload,
  onPickFiles,
  onUnpair,
}: Props) {
  const { t } = useLingui()
  const [confirming, setConfirming] = useState(false)
  const inFlight = status?.in_flight ?? []
  const now = useNow(inFlight.length > 0 || downloads.some((job) => job.status === 'running'))

  return (
    <section className="screen">
      <h2 className="screen__title status-online">
        <span className="status-online__dot" aria-hidden="true" />
        <Trans>Computer online</Trans>
      </h2>

      <button type="button" className="button" onClick={onPickFiles}>
        <Trans>Send files to the computer</Trans>
      </button>

      {uploads.length > 0 && (
        <ul className="jobs" aria-label={t`Uploads`}>
          {uploads.map((entry) => (
            <UploadRow key={entry.id} entry={entry} onCancel={() => onCancelUpload(entry.id)} />
          ))}
        </ul>
      )}

      {downloads.length > 0 && (
        <ul className="jobs" aria-label={t`Downloads`}>
          {downloads.map((job) => (
            <DownloadRow key={job.id} job={job} now={now} />
          ))}
        </ul>
      )}

      {status ? (
        <RunStatus status={status} now={now} />
      ) : (
        <p className="screen__lead">
          <Trans>Status unavailable right now</Trans>
        </p>
      )}

      <div className="unpair">
        {confirming ? (
          <>
            <p className="screen__hint">
              <Trans>
                Unpair this phone? To connect again you will need to scan a new pairing code.
              </Trans>
            </p>
            <div className="unpair__actions">
              <button type="button" className="button button--danger" onClick={onUnpair}>
                <Trans>Unpair</Trans>
              </button>
              <button type="button" className="button" onClick={() => setConfirming(false)}>
                <Trans>Cancel</Trans>
              </button>
            </div>
          </>
        ) : (
          <button
            type="button"
            className="button button--quiet"
            onClick={() => setConfirming(true)}
          >
            <Trans>Unpair this phone</Trans>
          </button>
        )}
      </div>
    </section>
  )
}
