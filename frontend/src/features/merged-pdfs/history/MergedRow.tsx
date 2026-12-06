import { Trans, useLingui } from '@lingui/react/macro'
import { Link } from 'react-router-dom'
import { formatDateTime } from '@/shared/utils/format'
import { mergedItemRoute } from '@/shared/utils/url'
import { useRunnerStatus } from '@/shared/contexts/RunnerStatusContext'
import { useTimingStats } from '@/shared/hooks/useTimingStats'
import Icon from '@/shared/components/Icon'
import ProgressBar from '@/shared/components/ProgressBar'
import ServiceError from '@/shared/components/ServiceError'
import StatusNode, { type StatusNodeState } from '@/shared/components/StatusNode'
import Tooltip from '@/shared/components/Tooltip'
import '@/styles/chip.css'
import { needsRecreate, summaryChip, type MergedRow } from './mergedRows'
import './MergedRow.css'

const NODE: Record<MergedRow['run']['state'], StatusNodeState> = {
  idle: 'done',
  waiting: 'pending',
  running: 'running',
  failed: 'failed',
}

// One history row: title, when it was made, its parts in merge order, and what a run on it is doing.
// A first creation has no stored entry, so it shows the file name and its run alone.
export default function MergedRowView({ course, row }: { course: string; row: MergedRow }) {
  const { t } = useLingui()
  const { status } = useRunnerStatus()
  const { item, run } = row
  // No stats lookup until the backend reports the merge's size, so the bar shows no ETA rather than a wrong one.
  const size = run.state === 'running' ? run.size : null
  const stats = useTimingStats(size === null ? null : 'merge_pdf', size ?? 0)

  const chip = item ? summaryChip(course, item, status?.inFlight ?? []) : null
  const className = `pipeline-row merged-row merged-row--${run.state}`

  const content = (
    <>
      <StatusNode state={NODE[run.state]} />
      <div className="pipeline-row-body">
        <div className="merged-row-title" dir="auto">
          {item?.title ?? row.name}
        </div>
        {item && (
          <>
            <div className="merged-row-date">{formatDateTime(Date.parse(item.createdAt))}</div>
            <ol className="merged-parts">
              {item.parts.map((part, i) => (
                <li key={`${i}|${part.kind}|${part.name}`} className="merged-part">
                  <bdi>{part.name}</bdi>
                  {!part.exists && <span className="chip chip--danger">{t`missing`}</span>}
                </li>
              ))}
            </ol>
          </>
        )}
        {run.state === 'waiting' && (
          <p className="merged-row-note">
            {run.on.kind === 'summary' ? (
              <Trans>
                Waiting for the summary of <bdi>{run.on.title}</bdi> to finish
              </Trans>
            ) : (
              t`Waiting for another merge to finish`
            )}
          </p>
        )}
        {run.state === 'running' && (
          <ProgressBar stats={stats} startedAt={Date.parse(run.startedAt) || Date.now()} />
        )}
        {run.state === 'failed' && (
          <p className="merged-row-error">
            <ServiceError failure={run.error} />
          </p>
        )}
      </div>
      {chip === 'summarizing' && <span className="chip chip--accent">{t`Summarizing`}</span>}
      {chip === 'summarized' && <span className="chip chip--ok">{t`Summarized`}</span>}
      {chip === 'outdated' && <span className="chip chip--warn">{t`Summary out of date`}</span>}
      {item?.stale && <span className="chip chip--warn">{t`Newer version available`}</span>}
      {item && needsRecreate(item) && (
        <span className="chip chip--neutral">{t`Re-create to summarize`}</span>
      )}
      {item && (
        <>
          <span className="runner-row-sep" aria-hidden="true" />
          <span className="pipeline-icon-btn" aria-hidden="true">
            <Icon icon="external-link" />
          </span>
        </>
      )}
    </>
  )

  return item ? (
    <Tooltip content={t`Click to open this merge's page`}>
      <Link className={`${className} merged-row--link`} to={mergedItemRoute(course, item.name)}>
        {content}
      </Link>
    </Tooltip>
  ) : (
    <div className={className}>{content}</div>
  )
}
