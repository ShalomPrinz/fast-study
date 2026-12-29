import Tooltip from '@/shared/components/Tooltip'
import { useState, useRef, useMemo, type ReactNode } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import { Document, Page, pdfjs } from 'react-pdf'
import Icon from '@/shared/components/Icon'
import EmptyCard from '@/shared/components/EmptyCard'
import { secretHeaders } from '@/services/runtime'
import { fitScale, shouldCaptureScroll, afterPageRender, zoomScrollState } from './pdfScroll'
import 'react-pdf/dist/Page/AnnotationLayer.css'
import 'react-pdf/dist/Page/TextLayer.css'
import '@/styles/spinner.css'
import '@/styles/pane-header.css'
import './PdfViewer.css'

pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url,
).toString()

interface Props {
  url: string
  show: boolean
  generating: boolean
  // Left out where no file on disk stands behind the PDF.
  onPopOut?: () => void
  // The card's button that creates the PDF.
  emptyAction?: ReactNode
  // Names the PDF when it is not the lecture's current one.
  label?: string
  // Opens zoomed out to the pane's width, for a pane narrower than a page.
  fitWidth?: boolean
}

export default function PdfViewer({
  url,
  show,
  generating,
  onPopOut,
  emptyAction,
  label,
  fitWidth = false,
}: Props) {
  const { t } = useLingui()
  const [numPages, setNumPages] = useState(0)
  const [page, setPage] = useState(1)
  const [scale, setScale] = useState(1.2)
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const capturedScrollRef = useRef({ top: 0, left: 0 })
  // Unknown page count = Infinity until onLoadSuccess clamps it to numPages.
  const pendingRef = useRef(Infinity)
  const prevViewRef = useRef({ url, generating })

  // pdf.js fetches the document over XHR, so the secret rides its own headers. Memoized because
  // react-pdf compares `file` by identity — a fresh literal would re-fetch the PDF every render.
  const file = useMemo(() => ({ url, httpHeaders: secretHeaders() }), [url])

  // Capture in the render phase, before React commits the change: the old pages are still mounted here.
  // The container ref is null while the spinner shows, which keeps the start-of-generate capture.
  if (shouldCaptureScroll(prevViewRef.current, { url, generating })) {
    const container = scrollContainerRef.current
    if (container) {
      capturedScrollRef.current = { top: container.scrollTop, left: container.scrollLeft }
    }
    pendingRef.current = Infinity
  }
  prevViewRef.current = { url, generating }

  // Fires per page once its canvas is laid out at real size; idempotent across pages.
  // Restore the captured scroll, or snap to the right edge (RTL) on first load.
  const handlePageRendered = () => {
    const container = scrollContainerRef.current
    if (!container) return
    const step = afterPageRender(pendingRef.current)
    pendingRef.current = step.pending
    if (!step.restore) return
    const { top, left } = capturedScrollRef.current
    if (top || left) {
      container.scrollTop = top
      container.scrollLeft = left
    } else {
      container.scrollLeft = container.scrollWidth
    }
  }

  const zoomTo = (next: number) => {
    const container = scrollContainerRef.current
    if (!container || next === scale) return
    const state = zoomScrollState({
      pending: pendingRef.current,
      captured: capturedScrollRef.current,
      live: { top: container.scrollTop, left: container.scrollLeft },
      ratio: next / scale,
      numPages,
    })
    capturedScrollRef.current = state.captured
    pendingRef.current = state.pending
    setScale(next)
  }

  // The indicator names the page under the middle of the viewport. react-pdf owns the page class,
  // so the rendered pages are read off the DOM rather than tracked in state.
  const handleScroll = () => {
    const container = scrollContainerRef.current
    if (!container) return
    const middle = container.getBoundingClientRect().top + container.clientHeight / 2
    const pages = Array.from(container.querySelectorAll<HTMLElement>('.react-pdf__Page'))
    const idx = pages.findIndex((p) => p.getBoundingClientRect().bottom > middle)
    setPage(idx === -1 ? Math.max(pages.length, 1) : idx + 1)
  }

  return (
    <div className="pdf-viewer">
      <div className="pane-header">
        <span className="pane-label">{label ?? <Trans>Current PDF</Trans>}</span>
        {show && !generating && (
          <div className="pdf-tools">
            <Tooltip content={t`Zoom out`} placement="bottom">
              <button
                className="pdf-zoom-btn"
                aria-label={t`Zoom out`}
                onClick={() => zoomTo(Math.max(scale - 0.2, 0.4))}
              >
                −
              </button>
            </Tooltip>
            <span className="pdf-zoom-label">{Math.round(scale * 100)}%</span>
            <Tooltip content={t`Zoom in`} placement="bottom">
              <button
                className="pdf-zoom-btn"
                aria-label={t`Zoom in`}
                onClick={() => zoomTo(Math.min(scale + 0.2, 4))}
              >
                +
              </button>
            </Tooltip>
            {numPages > 0 && (
              <span className="pdf-page-indicator">
                {page} / {numPages}
              </span>
            )}
            {onPopOut && (
              <Tooltip content={t`Open PDF`} placement="bottom">
                <button className="pdf-zoom-btn" aria-label={t`Open PDF`} onClick={onPopOut}>
                  <Icon icon="external-link" />
                </button>
              </Tooltip>
            )}
          </div>
        )}
      </div>

      {/* Wins over the placeholder so a first-ever generate spins too, instead of flashing "no PDF yet". */}
      {generating ? (
        <div className="pdf-doc-loading">
          <div className="spinner" />
        </div>
      ) : !show ? (
        <div className="pdf-placeholder">
          <EmptyCard icon="document" action={emptyAction}>
            <Trans>No PDF yet.</Trans>
          </EmptyCard>
        </div>
      ) : (
        <div className="pdf-scroll-container" ref={scrollContainerRef} onScroll={handleScroll}>
          <Document
            file={file}
            onLoadSuccess={async (pdf) => {
              const n = pdf.numPages
              pendingRef.current = Math.min(pendingRef.current, n)
              if (fitWidth) {
                const page = (await pdf.getPage(1)).getViewport({ scale: 1 }).width
                const pane = scrollContainerRef.current?.clientWidth
                if (pane) setScale(fitScale(pane, page))
              }
              setNumPages(n)
            }}
            loading={
              <div className="pdf-doc-loading">
                <div className="spinner" />
              </div>
            }
          >
            {Array.from({ length: numPages }, (_, i) => (
              <Page
                key={i}
                pageNumber={i + 1}
                scale={scale}
                renderTextLayer={false}
                renderAnnotationLayer={false}
                onRenderSuccess={handlePageRendered}
              />
            ))}
          </Document>
        </div>
      )}
    </div>
  )
}
