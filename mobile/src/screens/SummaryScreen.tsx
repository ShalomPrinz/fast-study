import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { Trans } from '@lingui/react/macro'
import { GatewayError, type Gateway } from '@/services/gateway'
import { lecturePath, type LibraryLecture, type SummaryBody } from '@/services/library'

// Markdown and math load with the first summary opened, not at app start.
const SummaryMarkdown = lazy(() => import('./SummaryMarkdown'))

interface Props {
  gateway: Gateway
  lecture: LibraryLecture
  onBack(): void
}

type Summary = { content: string } | 'loading' | 'missing' | 'failed'

export default function SummaryScreen({ gateway, lecture, onBack }: Props) {
  const [summary, setSummary] = useState<Summary>('loading')

  const load = useCallback(async () => {
    setSummary('loading')
    try {
      const body = await gateway.get<SummaryBody>(lecturePath(lecture, 'summary'))
      setSummary(body?.content ? { content: body.content } : 'missing')
    } catch (err) {
      setSummary(
        err instanceof GatewayError && err.code === 'file_not_found' ? 'missing' : 'failed',
      )
    }
  }, [gateway, lecture])

  useEffect(() => {
    void load()
  }, [load])

  const loading = (
    <p className="screen__lead">
      <Trans>Loading the summary…</Trans>
    </p>
  )

  return (
    <section className="screen">
      <div className="summary-head">
        <button type="button" className="button button--back" onClick={onBack}>
          <Trans>Back</Trans>
        </button>
        <div>
          <h2 className="screen__title">{lecture.name}</h2>
          <p className="screen__hint">{lecture.course}</p>
        </div>
      </div>

      {lecture.driveUrl && (
        <a className="button summary-pdf" href={lecture.driveUrl}>
          <Trans>Open the PDF in Drive</Trans>
        </a>
      )}

      {summary === 'loading' && loading}
      {summary === 'missing' && (
        <p className="screen__lead">
          <Trans>No summary yet</Trans>
        </p>
      )}
      {summary === 'failed' && (
        <>
          <p className="screen__lead">
            <Trans>Summary unavailable right now</Trans>
          </p>
          <button type="button" className="button" onClick={() => void load()}>
            <Trans>Try again</Trans>
          </button>
        </>
      )}
      {typeof summary === 'object' && (
        <Suspense fallback={loading}>
          <SummaryMarkdown gateway={gateway} lecture={lecture} content={summary.content} />
        </Suspense>
      )}
    </section>
  )
}
