import { useState, useEffect, useRef } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import { useNavigate } from 'react-router-dom'
import { useCourseTreeContext } from '@/shared/contexts/CourseTreeContext'
import { useLatestRequest } from '@/shared/hooks/useLatestRequest'
import { toast, toastInitResult } from '@/services/toaster'
import { isConnectionError } from '@/services/http'
import { failureOf } from '@/shared/utils/failure'
import ServiceError, { serviceErrorNode } from '@/shared/components/ServiceError'
import type { ServiceFailure } from '@/shared/i18n/serviceErrors'
import ConfirmModal from '@/shared/components/ConfirmModal'
import EmptyCard from '@/shared/components/EmptyCard'
import Icon from '@/shared/components/Icon'
import Tooltip from '@/shared/components/Tooltip'
import PdfViewer from '@/features/lectures/components/PdfViewer'
import MarkdownEditor from '@/features/lectures/components/MarkdownEditor'
import { statePdfBadge } from '@/features/lectures/utils/pdfBadge'
import type { DocSource } from '@/features/lectures/utils/docSource'
import {
  canUpdateDocPdf,
  diskChange,
  freshPdfLanded,
  updatePdfDisabled,
  restoreReason,
  updatePdfReason,
} from '@/features/lectures/utils/summaryBuffer'
import { cacheBustedUrl } from '@/features/lectures/utils/pdfUrl'
import '@/styles/spinner.css'
import '@/styles/button.css'
import '@/styles/chip.css'
import '@/styles/pane-header.css'
import './DocEditor.css'

// The editor of one markdown document and its PDF, over whichever `DocSource` the route supplies.
export default function DocEditor({ source }: { source: DocSource }) {
  const { t } = useLingui()
  const navigate = useNavigate()
  const { pdf: pdfState, error: runError } = source

  const [content, setContent] = useState('')
  // What is on disk, so the toolbar and the editor pane can tell an edited buffer from a clean one.
  const [savedContent, setSavedContent] = useState('')
  const [hasOriginal, setHasOriginal] = useState(false)
  // The figure names for link suggestions; null until fetched or when the fetch failed.
  const [figures, setFigures] = useState<string[] | null>(null)
  const [loading, setLoading] = useState(true)
  // The first read failed; `loading` stays true so every edit gate holds, and the pane shows this instead of the spinner.
  const [loadError, setLoadError] = useState<{ failure: ServiceFailure; report: boolean } | null>(
    null,
  )
  // A retry of a failed load is in flight: the card stays up (no spinner flash) and Retry is off.
  const [retrying, setRetrying] = useState(false)
  // The save cycle this view started; `generating` below also covers a render still running after a reload.
  const [updating, setUpdating] = useState(false)
  const [error, setError] = useState<ServiceFailure | null>(null)
  const [showPdf, setShowPdf] = useState(false)
  const [confirmRestore, setConfirmRestore] = useState(false)
  // the md changed on disk under an edited buffer; saving waits until the user picks a version.
  const [diskConflict, setDiskConflict] = useState(false)

  // True only while waiting for the pdf step this view started.
  const pdfFiredRef = useRef(false)
  // The PDF's mtime when that step was asked for, so the old file is not taken for the new one.
  const firedMtimeRef = useRef<number | null>(null)
  const latest = useLatestRequest()
  // The buffer as of the last render, for a disk read that resolves after later keystrokes.
  const bufferRef = useRef({ content, savedContent })
  bufferRef.current = { content, savedContent }
  // A re-read during our own save would compare the new disk text against the pre-save one and flag our
  // own write as a conflict, so it waits for the save and runs once after it.
  const savingRef = useRef(false)
  const rereadOwedRef = useRef(false)
  const mdMtime = pdfState?.mdMtime ?? null
  // A new array on every applied tree refresh, i.e. on every SSE notify.
  const { courses } = useCourseTreeContext()

  // Runs on every refresh; the ref limits it to the generate this view started, whose missing PDF
  // is the run's own delete — see docs/EDITOR.md.
  useEffect(() => {
    if (!pdfState) return
    const pdfExists = pdfState.pdfExists
    if (!pdfFiredRef.current) {
      setShowPdf(pdfExists)
      return
    }
    if (runError) {
      pdfFiredRef.current = false
      setUpdating(false)
      setShowPdf(pdfExists)
      // The runner status toasts every step error itself; the toolbar keeps it beside the button.
      setError(runError)
    } else if (
      freshPdfLanded({ exists: pdfExists, mtime: pdfState.pdfMtime }, firedMtimeRef.current)
    ) {
      pdfFiredRef.current = false
      setUpdating(false)
      setShowPdf(true)
    }
  }, [pdfState, runError])

  useEffect(() => {
    loadContent()
  }, [source.id])

  // A refetch on mdMtime keeps the old list meanwhile; only a new document drops it.
  useEffect(() => {
    setFigures(null)
  }, [source.id])

  useEffect(() => {
    let current = true
    source.fetchFigures?.().then(
      (names) => current && setFigures(names),
      () => {}, // a failed list means no suggestions and no flags; connection errors are toasted centrally
    )
    return () => {
      current = false
    }
    // mdMtime: the figures step or a re-summarize rewrites summary.md and the figures together.
  }, [source.id, mdMtime])

  // A failed load retries on the next tree refresh, so a service that came back recovers without a click.
  useEffect(() => {
    if (loadError) void loadContent(true)
  }, [courses])

  // Another window's save or a re-summarize reaches us as a new summary.md mtime on the SSE-refreshed tree.
  useEffect(() => {
    if (!loading) syncFromDisk()
  }, [mdMtime, loading])

  // A retry keeps the error card up until it succeeds; a fresh load (new document, restore) clears it.
  async function loadContent(retry = false) {
    setLoading(true)
    if (retry) setRetrying(true)
    else setLoadError(null)
    let data
    try {
      data = await latest(source.fetch())
    } catch (e) {
      // Connection errors are toasted centrally; the pane carries the failure until a retry or the next notify.
      setLoadError({ failure: failureOf(e), report: !isConnectionError(e) })
      setRetrying(false)
      return
    }
    if (!data) return
    setLoadError(null)
    setRetrying(false)
    setContent(data.content)
    setSavedContent(data.content)
    setHasOriginal(data.hasOriginal)
    setDiskConflict(false)
    setLoading(false)
  }

  // Re-reads summary.md: a clean buffer takes the new text, an edited one raises the conflict banner.
  async function syncFromDisk() {
    if (savingRef.current) {
      rereadOwedRef.current = true
      return
    }
    let data
    try {
      data = await latest(source.fetch())
    } catch {
      // A background re-read; the next notify retries, and connection errors are toasted centrally.
      return
    }
    if (!data) return
    // Started before our save and may have read its text; the owed re-read replaces it.
    if (savingRef.current) {
      rereadOwedRef.current = true
      return
    }
    const { content: current, savedContent: saved } = bufferRef.current
    const change = diskChange(current, saved, data.content)
    setHasOriginal(data.hasOriginal)
    if (change === 'none') return
    setSavedContent(data.content)
    if (change === 'reload') setContent(data.content)
    else setDiskConflict(true)
  }

  // Shows a failed write in the toolbar and as a toast; connection errors are toasted centrally.
  function reportFailure(e: unknown, fallback: string): void {
    const failure = e instanceof Error ? failureOf(e) : { message: fallback }
    if (!isConnectionError(e)) toast('error', serviceErrorNode(failure))
    setError(failure)
  }

  // Writes the editor buffer to summary.md; false means it failed and was already reported.
  async function persist(): Promise<boolean> {
    savingRef.current = true
    try {
      await source.save(content)
      // The owed re-read runs before this state commits, so it must already compare against the saved text.
      bufferRef.current.savedContent = content
      setSavedContent(content)
      setHasOriginal(true)
      return true
    } catch (e) {
      reportFailure(e, t`Failed to save summary`)
      return false
    } finally {
      savingRef.current = false
      if (rereadOwedRef.current) {
        rereadOwedRef.current = false
        void syncFromDisk()
      }
    }
  }

  async function handleRestore() {
    setConfirmRestore(false)
    setError(null)
    try {
      await source.restore()
    } catch (e) {
      reportFailure(e, t`Failed to restore the original summary`)
      return
    }
    await loadContent()
  }

  // One action rather than two: a saved summary whose PDF still shows the old text is never what
  // the editor wanted, so the buffer and the PDF always move together.
  async function handleSaveAndUpdatePdf() {
    setUpdating(true)
    setError(null)
    firedMtimeRef.current = pdfState?.pdfMtime ?? null
    if (!(await persist())) {
      setUpdating(false)
      return
    }
    // `fresh` has the backend delete the old PDF inside the lecture lock, so a `busy` answer leaves it
    // in place; a delete it cannot make (a viewer holding the file) arrives as the step's error.
    try {
      const initResult = await source.runPdf()
      if (initResult.status !== 'started') {
        toastInitResult(initResult, { busy: t`Step already running` })
        setUpdating(false)
        return
      }
    } catch (e) {
      reportFailure(e, t`Failed to generate PDF`)
      setUpdating(false)
      return
    }
    source.markStarted()
    pdfFiredRef.current = true
  }

  const pdfUrl = cacheBustedUrl(source.pdfUrl, pdfState?.pdfMtime ?? null)
  const badge = pdfState && statePdfBadge(pdfState)
  const dirty = !loading && content !== savedContent
  // A stale or absent PDF is work to do even on a clean buffer: the press rebuilds it from disk.
  const canUpdate = canUpdateDocPdf(content, dirty, pdfState)
  const blank = !loading && !content.trim()
  const generating = updating || source.rendering
  // A run answers `busy` while any step holds the document.
  const inflight = source.busy
  const restoreWhy = restoreReason({
    hasOriginal,
    generating,
    loading,
    loadFailed: !!loadError,
  })
  const updateReason = updatePdfReason({
    inflight,
    generating,
    blank,
    canUpdate,
    loading,
    loadFailed: !!loadError,
    diskConflict,
  })

  return (
    <div className="edit-view">
      <div className="edit-toolbar">
        <button className="edit-back" onClick={() => navigate(source.backRoute)}>
          <Icon icon="chevron-start" />
          <Trans>Back</Trans>
        </button>
        <span className="edit-toolbar-divider" />
        <h2 className="edit-title" dir="auto">
          {source.title}
        </h2>
        {badge && (
          <Tooltip content={badge.title} placement="bottom">
            <span className="chip chip--warn edit-pdf-chip" role="status">
              <Icon icon="warning" />
              {badge.kind === 'stale'
                ? t`PDF is older than this summary`
                : t`PDF rendered with warnings`}
            </span>
          </Tooltip>
        )}
        <div className="edit-toolbar-actions">
          <Tooltip
            content={
              restoreWhy === 'no-original'
                ? t`No original saved`
                : restoreWhy === 'load-failed'
                  ? t`The summary couldn't be loaded`
                  : restoreWhy === 'busy'
                    ? t`Wait for the PDF update or load to finish`
                    : t`Discard all edits`
            }
          >
            <button
              className="btn btn--ghost edit-restore"
              onClick={() => setConfirmRestore(true)}
              disabled={restoreWhy !== null}
            >
              <Trans>Restore original</Trans>
            </button>
          </Tooltip>
          <Tooltip
            placement="bottom"
            content={
              updateReason === 'busy'
                ? t`Step already running`
                : updateReason === 'conflict'
                  ? t`Choose "Load new version" or "Keep my edits" first`
                  : updateReason === 'load-failed'
                    ? t`The summary couldn't be loaded`
                    : updateReason === 'loading'
                      ? t`Wait for the summary to finish loading`
                      : updateReason === 'blank'
                        ? t`The summary is empty`
                        : updateReason === 'current'
                          ? t`Already up to date`
                          : undefined
            }
          >
            <button
              className="btn btn--primary"
              onClick={handleSaveAndUpdatePdf}
              disabled={updatePdfDisabled({
                canUpdate,
                generating,
                inflight,
                loading,
                diskConflict,
              })}
            >
              {generating ? t`Updating PDF…` : t`Save & update PDF`}
            </button>
          </Tooltip>
        </div>
      </div>

      {diskConflict && (
        <div className="edit-conflict" role="alert">
          <span>
            <Trans>
              This summary changed in another window or was regenerated. Load the new version, or
              keep your edits and save over it.
            </Trans>
          </span>
          <button
            className="btn btn--ghost"
            onClick={() => {
              setContent(savedContent)
              setDiskConflict(false)
            }}
          >
            <Trans>Load new version</Trans>
          </button>
          <button className="btn btn--ghost" onClick={() => setDiskConflict(false)}>
            <Trans>Keep my edits</Trans>
          </button>
        </div>
      )}

      {error && (
        <p className="edit-error">
          <ServiceError failure={error} />
        </p>
      )}

      <div className="edit-panels">
        <div className="edit-panel edit-panel--pdf">
          <PdfViewer
            url={pdfUrl}
            show={showPdf}
            generating={generating}
            onPopOut={source.openPdf}
          />
        </div>

        <div className="edit-panel edit-panel--text">
          <div className="pane-header">
            <span className="pane-label">{source.mdName}</span>
            {dirty && (
              <span className="edit-unsaved" role="status">
                <span className="edit-unsaved-dot" />
                <Trans>Unsaved changes</Trans>
              </span>
            )}
          </div>
          {loadError ? (
            <div className="edit-loading edit-load-error">
              <EmptyCard
                icon="warning"
                error
                action={
                  <Tooltip content={retrying ? t`Loading the summary…` : undefined}>
                    <button
                      className="btn btn--ghost"
                      disabled={retrying}
                      onClick={() => void loadContent(true)}
                    >
                      <Trans>Retry</Trans>
                    </button>
                  </Tooltip>
                }
              >
                {serviceErrorNode(
                  loadError.failure,
                  undefined,
                  loadError.failure.code ? undefined : t`Couldn't load the summary`,
                  loadError.report,
                )}
              </EmptyCard>
            </div>
          ) : loading ? (
            <div className="edit-loading">
              <div className="spinner" />
            </div>
          ) : (
            <MarkdownEditor value={content} onChange={setContent} figures={figures} />
          )}
        </div>
      </div>

      {confirmRestore && (
        <ConfirmModal
          message={t`All edits will be discarded and the original AI summary restored.`}
          warning={t`This cannot be undone.`}
          onConfirm={handleRestore}
          onCancel={() => setConfirmRestore(false)}
        />
      )}
    </div>
  )
}
