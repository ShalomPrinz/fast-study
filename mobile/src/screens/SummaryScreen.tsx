import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { Trans } from '@lingui/react/macro'
import type { Gateway } from '@/services/gateway'
import type { LibraryLecture } from '@/services/library'
import { openPdfElsewhere, type OpenOutcome } from '@/services/openPdf'
import { summaryPdf } from '@/services/pdfCache'
import OpenIcon from './OpenIcon'
import OpenNotice from './OpenNotice'
import { summaryFailure } from './summaryLoad'

// pdf.js loads with the first summary opened, not at app start.
const PdfView = lazy(() => import('./PdfView'))

interface Props {
  gateway: Gateway
  lecture: LibraryLecture
  onBack(): void
}

type Summary = { blob: Blob } | 'loading' | 'missing' | 'failed'

export default function SummaryScreen({ gateway, lecture, onBack }: Props) {
  const [summary, setSummary] = useState<Summary>('loading')
  const [opening, setOpening] = useState<OpenOutcome | 'busy' | null>(null)

  const openElsewhere = async (blob: Blob) => {
    setOpening('busy')
    setOpening(await openPdfElsewhere(async () => blob, lecture.name))
  }

  const load = useCallback(async () => {
    const { pdf } = lecture
    if (!pdf) return setSummary('missing')
    setSummary('loading')
    try {
      const blob = await summaryPdf(gateway, { ...lecture, pdf })
      setSummary({ blob })
    } catch (err) {
      setSummary(summaryFailure(err))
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

      {typeof summary === 'object' && (
        <button
          type="button"
          className="button button--with-icon"
          disabled={opening === 'busy'}
          onClick={() => void openElsewhere(summary.blob)}
        >
          <OpenIcon />
          <Trans>Open in another app</Trans>
        </button>
      )}
      <OpenNotice outcome={opening} />

      {lecture.driveUrl && (
        <a className="button summary-pdf" href={lecture.driveUrl}>
          <Trans>Open the PDF in Drive</Trans>
        </a>
      )}

      {summary === 'loading' && loading}
      {summary === 'missing' && (
        <p className="screen__lead">
          <Trans>No PDF yet</Trans>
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
          <PdfView blob={summary.blob} onError={() => setSummary('failed')} />
        </Suspense>
      )}
    </section>
  )
}
