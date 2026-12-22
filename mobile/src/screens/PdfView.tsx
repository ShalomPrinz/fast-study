import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  GlobalWorkerOptions,
  getDocument,
  RenderingCancelledException,
  type PDFDocumentLoadingTask,
  type PDFPageProxy,
} from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { isNearNow } from './pageSeen'

// pdf.js's modern build needs a current WebView, which Android updates through Google Play.
GlobalWorkerOptions.workerSrc = workerUrl

const MAX_ZOOM = 3
// pdf.js's own viewer caps a canvas at this many pixels on Android; a bigger one can draw blank.
const MAX_PIXELS = 5_242_880

interface Props {
  blob: Blob
  onError(): void
}

export default function PdfView({ blob, onError }: Props) {
  const [pages, setPages] = useState<PDFPageProxy[]>([])
  const failed = useRef(onError)
  failed.current = onError
  const { frame, sheet, zoom } = usePinchZoom()

  useEffect(() => {
    let cancelled = false
    let task: PDFDocumentLoadingTask | null = null
    setPages([])
    void (async () => {
      try {
        const data = new Uint8Array(await blob.arrayBuffer())
        if (cancelled) return
        task = getDocument({ data, enableXfa: false })
        const doc = await task.promise
        const loaded = await Promise.all(
          Array.from({ length: doc.numPages }, (_, i) => doc.getPage(i + 1)),
        )
        if (!cancelled) setPages(loaded)
      } catch {
        if (!cancelled) failed.current()
      }
    })()
    return () => {
      cancelled = true
      void task?.destroy()
    }
  }, [blob])

  // Pages read left to right whatever the app's language, which also keeps the side scroll simple.
  return (
    <div ref={frame} className="pdf" dir="ltr">
      <div ref={sheet} className="pdf__sheet" style={{ inlineSize: `${zoom * 100}%` }}>
        {pages.map((page) => (
          <Page key={page.pageNumber} page={page} failed={failed} />
        ))}
      </div>
    </div>
  )
}

// A canvas let go: zero size hands its memory back at once, not at the next collection.
function release(canvas: Element | null) {
  if (canvas instanceof HTMLCanvasElement) {
    canvas.width = 0
    canvas.height = 0
  }
}

// Only pages on or near the screen are drawn, at the device's pixels for their width (which the
// zoom sets); a page scrolled away gives its canvas back.
function Page({ page, failed }: { page: PDFPageProxy; failed: { current(): void } }) {
  const box = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(false)
  const [width, setWidth] = useState(0)
  const base = page.getViewport({ scale: 1 })

  useEffect(() => {
    const el = box.current
    if (!el) return
    const seen = new IntersectionObserver((entries) => setNear(isNearNow(entries)), {
      rootMargin: '50% 0px',
    })
    const sized = new ResizeObserver(() => setWidth(el.clientWidth))
    seen.observe(el)
    sized.observe(el)
    return () => {
      seen.disconnect()
      sized.disconnect()
    }
  }, [])

  useEffect(() => {
    const el = box.current
    if (!el) return
    if (!near || width === 0) {
      release(el.firstElementChild)
      el.replaceChildren()
      page.cleanup()
      return
    }
    let scale = (width / base.width) * window.devicePixelRatio
    const area = base.width * base.height * scale * scale
    if (area > MAX_PIXELS) scale *= Math.sqrt(MAX_PIXELS / area)
    const viewport = page.getViewport({ scale })
    // Drawn off screen, then swapped in, so a redraw for a new width never blanks the page.
    const canvas = document.createElement('canvas')
    canvas.width = Math.floor(viewport.width)
    canvas.height = Math.floor(viewport.height)
    let live = true
    const task = page.render({ canvas, viewport })
    task.promise.then(
      () => {
        if (!live) return release(canvas)
        release(el.firstElementChild)
        el.replaceChildren(canvas)
      },
      (err) => {
        release(canvas)
        // A cancel is a newer draw or an unmount; anything else is a WebView that cannot draw.
        if (live && !(err instanceof RenderingCancelledException)) failed.current()
      },
    )
    return () => {
      live = false
      task.cancel()
    }
  }, [near, width, page, base.width, base.height])

  useEffect(() => () => release(box.current?.firstElementChild ?? null), [])

  return (
    <div
      ref={box}
      className="pdf__page"
      style={{ aspectRatio: `${base.width} / ${base.height}` }}
    />
  )
}

interface Pinch {
  start: number
  zoom: number
  // The fingers' midpoint on screen, which stays put while they move.
  x: number
  y: number
}

const spread = (t: TouchList) =>
  Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY)

// The WebView's own zoom is off, so a two-finger pinch on the pages scales them with a transform
// while the fingers move, then sets the zoom they settled on: the pages widen, redraw sharp, and
// the scroll moves so the point under the fingers stays there.
function usePinchZoom() {
  const frame = useRef<HTMLDivElement>(null)
  const sheet = useRef<HTMLDivElement>(null)
  const [zoom, setZoom] = useState(1)
  const zoomRef = useRef(1)
  const settled = useRef<{ from: number; x: number; y: number; left: number } | null>(null)

  useEffect(() => {
    const el = frame.current
    const inner = sheet.current
    if (!el || !inner) return
    let pinch: Pinch | null = null
    let next = 1

    const begin = (e: TouchEvent) => {
      if (e.touches.length !== 2) return
      const rect = inner.getBoundingClientRect()
      const x = (e.touches[0].clientX + e.touches[1].clientX) / 2
      const y = (e.touches[0].clientY + e.touches[1].clientY) / 2
      pinch = { start: spread(e.touches), zoom: zoomRef.current, x, y }
      next = zoomRef.current
      inner.style.transformOrigin = `${x - rect.left}px ${y - rect.top}px`
    }
    const move = (e: TouchEvent) => {
      if (!pinch || e.touches.length !== 2) return
      e.preventDefault()
      next = Math.min(Math.max((pinch.zoom * spread(e.touches)) / pinch.start, 1), MAX_ZOOM)
      inner.style.transform = `scale(${next / pinch.zoom})`
    }
    const end = () => {
      if (!pinch) return
      const { zoom: from, x, y } = pinch
      pinch = null
      inner.style.transform = ''
      if (next === from) return
      settled.current = { from, x, y, left: el.scrollLeft }
      zoomRef.current = next
      setZoom(next)
    }

    el.addEventListener('touchstart', begin, { passive: true })
    el.addEventListener('touchmove', move, { passive: false })
    el.addEventListener('touchend', end)
    el.addEventListener('touchcancel', end)
    return () => {
      el.removeEventListener('touchstart', begin)
      el.removeEventListener('touchmove', move)
      el.removeEventListener('touchend', end)
      el.removeEventListener('touchcancel', end)
    }
  }, [])

  // After the pages widen: keep the point that was under the fingers under them.
  useLayoutEffect(() => {
    const el = frame.current
    const inner = sheet.current
    const at = settled.current
    if (!el || !inner || !at) return
    settled.current = null
    const ratio = zoom / at.from
    // The sheet's top has not moved yet, so the point is (y - top) into it, now `ratio` times that.
    const dx = at.x - el.getBoundingClientRect().left
    el.scrollLeft = (at.left + dx) * ratio - dx
    window.scrollBy(0, (at.y - inner.getBoundingClientRect().top) * (ratio - 1))
  }, [zoom])

  return { frame, sheet, zoom }
}
