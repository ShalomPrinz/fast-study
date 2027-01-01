import {
  Component,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { Spot } from '@/services/bookmarks'
import type { Connection } from '@/services/connection'
import type { DoneMarks } from '@/services/done'
import { copyText, sharePdf, type HandOver } from '@/services/handOver'
import type { LibraryLecture } from '@/services/library'
import { downloadLecture, lectureState, openSummary } from '@/services/offline'
import { openPdfElsewhere, type OpenOutcome } from '@/services/openPdf'
import { repeatChoice, savedChoice, type StudyChoice } from '@/services/studyChoice'
import { summaryText } from '@/services/summaryText'
import DoneToggle, { DoneButton } from './DoneToggle'
import HandOverNotice from './HandOverNotice'
import { CopyIcon, DriveIcon, ShareIcon, SparkleIcon } from './icons'
import OpenIcon from './OpenIcon'
import OpenNotice from './OpenNotice'
import StudyAgain from './StudyAgain'
import { summaryFailure, summaryUnreadable, type Summary } from './summaryLoad'
import { useStudyText } from './useStudyText'

// pdf.js loads with the first summary opened, not at app start.
const PdfView = lazy(() => import('./PdfView'))

interface Props {
  // Read at each load, so the desktop coming or going leaves an open summary as it is.
  connection: Connection
  marks: DoneMarks
  lecture: LibraryLecture
  // A bookmark's spot to open the PDF at.
  at?: Spot
  onBack(): void
  onStudy(): void
}

export default function SummaryScreen({ connection, marks, lecture, at, onBack, onStudy }: Props) {
  const { t } = useLingui()
  const [summary, setSummary] = useState<Summary>('loading')
  const [opening, setOpening] = useState<OpenOutcome | 'busy' | null>(null)

  const [handed, setHanded] = useState<{
    action: 'copy' | 'share' | 'study'
    outcome: HandOver | 'busy'
  } | null>(null)
  const busy = opening === 'busy' || handed?.outcome === 'busy'
  const wait = busy ? t`Preparing the summary…` : undefined

  const hand = async (action: 'copy' | 'share' | 'study', handOver: Promise<HandOver>) => {
    setOpening(null)
    setHanded({ action, outcome: 'busy' })
    const outcome = await handOver
    setHanded({ action, outcome })
    return outcome
  }

  // Picked again on the Study with AI screen, which this page comes back from by mounting anew.
  const [choice] = useState(savedChoice)
  const studyText = useStudyText(connection, lecture)
  const studyAgain = async (chosen: StudyChoice) => {
    const outcome = await hand('study', repeatChoice(chosen, studyText(), lecture.name))
    if (outcome === 'no_app') onStudy()
  }

  const openElsewhere = async (blob: Blob) => {
    setHanded(null)
    setOpening('busy')
    setOpening(await openPdfElsewhere(blob, lecture.name))
  }

  const load = useCallback(async () => {
    const { pdf } = lecture
    if (!pdf) return setSummary('missing')
    setSummary('loading')
    try {
      const blob = await openSummary(connection.gateway(), { ...lecture, pdf })
      setSummary({ blob })
    } catch (err) {
      setSummary(summaryFailure(err))
    }
  }, [connection, lecture])

  useEffect(() => {
    void load()
  }, [load])

  // The phone's saved copy against the computer's; asked beside the load, never ahead of it. `unsaved`: the
  // new summary shows, but the phone could not save it.
  const [update, setUpdate] = useState<'offered' | 'busy' | 'failed' | 'unsaved' | null>(null)
  const online = connection.gateway() !== null
  useEffect(() => {
    if (!online) return
    let live = true
    lectureState(lecture).then(
      (state) => {
        if (live) setUpdate(state === 'newer' ? 'offered' : null)
      },
      () => {},
    )
    return () => {
      live = false
    }
  }, [lecture, online])

  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const bringUpToDate = async () => {
    const gateway = connection.gateway()
    if (!gateway) return setUpdate('failed')
    setUpdate('busy')
    let shown = false
    try {
      await downloadLecture(gateway, lecture, undefined, (blob) => {
        shown = true
        if (mounted.current) setSummary({ blob })
      })
      if (mounted.current) setUpdate(null)
    } catch {
      if (mounted.current) setUpdate(shown ? 'unsaved' : 'failed')
    }
  }

  const unreadable = useCallback(() => setSummary(summaryUnreadable), [])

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
        <div className="summary-head__name">
          <h2 className="screen__title">{lecture.name}</h2>
          <p className="screen__hint">{lecture.course}</p>
        </div>
        <DoneToggle marks={marks} lecture={lecture} />
      </div>

      {update && online && (
        <div className="summary-update" role="status">
          <p>
            {update === 'unsaved' ? (
              <Trans>This is the new summary, but it couldn't be saved on this phone.</Trans>
            ) : (
              <Trans>There is a newer summary on the computer</Trans>
            )}
          </p>
          {update === 'failed' && (
            <p className="summary-update__failed">
              <Trans>The update didn't work. Try again.</Trans>
            </p>
          )}
          <button
            type="button"
            className="button"
            disabled={update === 'busy'}
            title={update === 'busy' ? t`Updating the summary…` : undefined}
            onClick={() => void bringUpToDate()}
          >
            {update === 'busy' ? <Trans>Updating…</Trans> : <Trans>Update</Trans>}
          </button>
        </div>
      )}

      {typeof summary === 'object' && lecture.hasSummary && choice && (
        <button
          type="button"
          className="button button--primary button--with-icon study-again"
          disabled={busy}
          title={wait}
          onClick={() => void studyAgain(choice)}
        >
          <StudyAgain
            choice={choice}
            done={handed?.action === 'study' && handed.outcome === 'done'}
          />
        </button>
      )}
      {typeof summary === 'object' && lecture.hasSummary && (
        <button
          type="button"
          className={`button button--with-icon study-open ${choice ? '' : 'button--primary'}`}
          onClick={onStudy}
        >
          {choice ? (
            <Trans>More ways to study with AI</Trans>
          ) : (
            <>
              <SparkleIcon />
              <Trans>Study with AI</Trans>
            </>
          )}
        </button>
      )}
      {(typeof summary === 'object' || lecture.driveUrl) && (
        <div className="summary-actions">
          {typeof summary === 'object' && lecture.hasSummary && (
            <button
              type="button"
              className="button button--tile"
              disabled={busy}
              title={wait}
              onClick={() =>
                void hand('copy', copyText(summaryText(connection.gateway(), lecture)))
              }
            >
              <CopyIcon />
              {handed?.action === 'copy' && handed.outcome === 'done' ? (
                <Trans>Copied</Trans>
              ) : (
                <Trans>Copy</Trans>
              )}
            </button>
          )}
          {typeof summary === 'object' && (
            <>
              <button
                type="button"
                className="button button--tile"
                disabled={busy}
                title={wait}
                onClick={() => void hand('share', sharePdf(summary.blob, lecture.name))}
              >
                <ShareIcon />
                <Trans>Share</Trans>
              </button>
              <button
                type="button"
                className="button button--tile summary-open"
                disabled={busy}
                title={wait}
                aria-label={t`Open in another app`}
                onClick={() => void openElsewhere(summary.blob)}
              >
                <OpenIcon />
                <Trans>Open</Trans>
              </button>
            </>
          )}
          {lecture.driveUrl && (
            <a
              className="button button--tile"
              href={lecture.driveUrl}
              aria-label={t`Open the PDF in Drive`}
            >
              <DriveIcon />
              Drive
            </a>
          )}
        </div>
      )}
      <OpenNotice outcome={opening} />
      <HandOverNotice outcome={handed?.outcome ?? null} />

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
      {typeof summary === 'object' && summary.unreadable && (
        <p className="screen__lead summary-unreadable">
          <Trans>This phone can't show the summary here. Open it in another app.</Trans>
        </p>
      )}
      {typeof summary === 'object' && !summary.unreadable && (
        <DrawGuard onError={unreadable}>
          <Suspense fallback={loading}>
            <PdfView blob={summary.blob} lecture={lecture} at={at} onError={unreadable} />
          </Suspense>
        </DrawGuard>
      )}
      {typeof summary === 'object' && <DoneButton marks={marks} lecture={lecture} />}
    </section>
  )
}

// pdf.js failing to load or draw on an old WebView would otherwise unmount the whole app.
class DrawGuard extends Component<{ onError(): void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch() {
    this.props.onError()
  }

  render() {
    return this.state.failed ? null : this.props.children
  }
}
