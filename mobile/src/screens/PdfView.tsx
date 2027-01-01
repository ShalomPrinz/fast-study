import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { useLingui } from '@lingui/react/macro'
import {
  GlobalWorkerOptions,
  getDocument,
  RenderingCancelledException,
  type PDFDocumentLoadingTask,
  type PDFPageProxy,
} from 'pdfjs-dist/legacy/build/pdf.mjs'
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'
import {
  bookmarks,
  pageIn,
  sameLecture,
  useBookmarks,
  type Bookmark,
  type Spot,
} from '@/services/bookmarks'
import type { LectureId } from '@/services/library'
import BookmarkSheet from './BookmarkSheet'
import { BookmarkIcon } from './icons'
import { isNearNow } from './pageSeen'

// pdf.js's modern build needs a current WebView, which Android updates through Google Play.
GlobalWorkerOptions.workerSrc = workerUrl

const MAX_ZOOM = 3
// pdf.js's own viewer caps a canvas at this many pixels on Android; a bigger one can draw blank.
const MAX_PIXELS = 5_242_880

// How long a finger rests without moving before it sets a bookmark, and how far it may drift meanwhile.
const PRESS_MS = 500
const PRESS_SLOP = 10

interface Props {
  blob: Blob
  lecture: LectureId
  // A bookmark's spot, scrolled to once the pages are laid out.
  at?: Spot
  onError(): void
}

export default function PdfView({ blob, lecture, at, onError }: Props) {
  const [pages, setPages] = useState<PDFPageProxy[]>([])
  const failed = useRef(onError)
  failed.current = onError
  const { frame, sheet, zoom, pinching } = usePinchZoom()
  const [editing, setEditing] = useState<{ id: string; fresh: boolean } | null>(null)
  const marks = useBookmarks().filter((b) => sameLecture(b, lecture))
  useLongPress(frame, sheet, (spot) => {
    setEditing({ id: bookmarks.add(lecture, spot).id, fresh: true })
  })

  // Once, when the pages first stand at their size: the spot a third down the screen, so what leads to it shows.
  const opened = useRef(false)
  useLayoutEffect(() => {
    const inner = sheet.current
    if (!at || opened.current || !inner || pages.length === 0) return
    opened.current = true
    const box = inner.children[pageIn(at, pages.length) - 1]
    if (!box) return
    const rect = box.getBoundingClientRect()
    window.scrollTo(0, Math.max(0, scrollY + rect.top + rect.height * at.y - innerHeight / 3))
  }, [at, pages, sheet])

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
  // The sheet stays out of the frame, whose touch listeners would take a press or a pinch on it for the pages'.
  return (
    <>
      <div ref={frame} className="pdf" dir="ltr">
        <div ref={sheet} className="pdf__sheet" style={{ '--zoom': zoom } as CSSProperties}>
          {pages.map((page) => (
            <Page
              key={page.pageNumber}
              page={page}
              zoom={zoom}
              pinching={pinching}
              failed={failed}
              marks={marks.filter((b) => pageIn(b, pages.length) === page.pageNumber)}
              onMark={(id) => setEditing({ id, fresh: false })}
            />
          ))}
        </div>
      </div>
      {editing && (
        <BookmarkSheet id={editing.id} fresh={editing.fresh} onClose={() => setEditing(null)} />
      )}
    </>
  )
}

// A long press on a page, with one finger that stays put and no scroll meanwhile, hands on the spot under it.
// A second finger, a move or a scroll cancels it, so it never fires in a pinch or a fling; the lift after it
// is held back, so it taps nothing.
function useLongPress(
  frame: { current: HTMLElement | null },
  sheet: { current: HTMLElement | null },
  onPress: (spot: Spot) => void,
) {
  const press = useRef(onPress)
  press.current = onPress
  useEffect(() => {
    const el = frame.current
    if (!el) return
    let timer: ReturnType<typeof setTimeout> | undefined
    let from = { x: 0, y: 0 }
    let fired = false
    const cancel = () => {
      clearTimeout(timer)
      timer = undefined
    }
    const begin = (e: TouchEvent) => {
      cancel()
      fired = false
      if (e.touches.length !== 1) return
      const touch = e.touches[0]
      from = { x: touch.clientX, y: touch.clientY }
      // A marker is a button of its own.
      if ((e.target as Element).closest('.pdf__mark')) return
      timer = setTimeout(() => {
        timer = undefined
        const spot = spotAt(sheet.current, from.y)
        if (!spot) return
        fired = true
        press.current(spot)
      }, PRESS_MS)
    }
    const move = (e: TouchEvent) => {
      const touch = e.touches[0]
      if (touch && Math.hypot(touch.clientX - from.x, touch.clientY - from.y) > PRESS_SLOP) cancel()
    }
    const end = (e: TouchEvent) => {
      cancel()
      if (fired && e.cancelable) e.preventDefault()
      fired = false
    }
    // The WebView's own long press menu.
    const menu = (e: Event) => e.preventDefault()
    el.addEventListener('touchstart', begin, { passive: true })
    el.addEventListener('touchmove', move, { passive: true })
    el.addEventListener('touchend', end)
    el.addEventListener('touchcancel', cancel)
    el.addEventListener('scroll', cancel, { passive: true })
    el.addEventListener('contextmenu', menu)
    window.addEventListener('scroll', cancel, { passive: true })
    return () => {
      cancel()
      el.removeEventListener('touchstart', begin)
      el.removeEventListener('touchmove', move)
      el.removeEventListener('touchend', end)
      el.removeEventListener('touchcancel', cancel)
      el.removeEventListener('scroll', cancel)
      el.removeEventListener('contextmenu', menu)
      window.removeEventListener('scroll', cancel)
    }
  }, [frame, sheet])
}

// The page under a point on screen and how far down it the point is; null in the gap between two pages.
function spotAt(inner: HTMLElement | null, y: number): Spot | null {
  if (!inner) return null
  const boxes = [...inner.children]
  for (let i = 0; i < boxes.length; i++) {
    const rect = boxes[i].getBoundingClientRect()
    if (y >= rect.top && y <= rect.bottom && rect.height > 0) {
      return { page: i + 1, y: (y - rect.top) / rect.height }
    }
  }
  return null
}

// A canvas let go: zero size hands its memory back at once, not at the next collection.
function release(canvas: Element | null) {
  if (canvas instanceof HTMLCanvasElement) {
    canvas.width = 0
    canvas.height = 0
  }
}

// Only pages on or near the screen are drawn, at the device's pixels for their width (which the
// zoom sets); a page scrolled away gives its canvas back. While the fingers move, the last drawing stretches.
function Page({
  page,
  zoom,
  pinching,
  failed,
  marks,
  onMark,
}: {
  page: PDFPageProxy
  zoom: number
  pinching: { current: boolean }
  failed: { current(): void }
  marks: Bookmark[]
  onMark(id: string): void
}) {
  const { t } = useLingui()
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
    const sized = new ResizeObserver(() => {
      if (!pinching.current) setWidth(el.clientWidth)
    })
    seen.observe(el)
    sized.observe(el)
    return () => {
      seen.disconnect()
      sized.disconnect()
    }
  }, [pinching])

  useEffect(() => {
    if (box.current) setWidth(box.current.clientWidth)
  }, [zoom])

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

  // The canvas's own box, under the page's bookmarks: a redraw swaps its child only.
  return (
    <div className="pdf__page" style={{ aspectRatio: `${base.width} / ${base.height}` }}>
      <div ref={box} className="pdf__drawing" />
      {marks.map((mark) => (
        <button
          key={mark.id}
          type="button"
          className="pdf__mark"
          style={{ '--at': `${mark.y * 100}%` } as CSSProperties}
          aria-label={mark.note.trim() || t`Bookmark`}
          onClick={() => onMark(mark.id)}
        >
          <BookmarkIcon />
        </button>
      ))}
    </div>
  )
}

interface Pinch {
  start: number
  zoom: number
  // The fingers' midpoint on screen, and the sheet's point under it, unzoomed.
  x: number
  y: number
  at: { x: number; y: number }
  // Where the pinch last left the scroll.
  left: number
  top: number
}

const spread = (t: TouchList) =>
  Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY)

// The WebView's own zoom is off: each step of a two-finger pinch lays the sheet out at its zoom (screens.css)
// and scrolls the point under the fingers back there, so lifting them only redraws the pages sharp.
function usePinchZoom() {
  const frame = useRef<HTMLDivElement>(null)
  const sheet = useRef<HTMLDivElement>(null)
  const [zoom, setZoom] = useState(1)
  const pinching = useRef(false)

  useEffect(() => {
    const el = frame.current
    const inner = sheet.current
    if (!el || !inner) return
    let pinch: Pinch | null = null
    let now = 1

    const pointAt = (x: number, y: number) => {
      const rect = inner.getBoundingClientRect()
      return { x: (x - rect.left) / now, y: (y - rect.top) / now }
    }
    const begin = (e: TouchEvent) => {
      if (e.touches.length !== 2) return
      const x = (e.touches[0].clientX + e.touches[1].clientX) / 2
      const y = (e.touches[0].clientY + e.touches[1].clientY) / 2
      const at = pointAt(x, y)
      pinch = { start: spread(e.touches), zoom: now, x, y, at, left: el.scrollLeft, top: scrollY }
      pinching.current = true
    }
    const move = (e: TouchEvent) => {
      if (!pinch || e.touches.length !== 2) return
      // A scroll the first finger had begun cannot be stopped, so the point moves along with it.
      if (e.cancelable) e.preventDefault()
      pinch.x -= el.scrollLeft - pinch.left
      pinch.y -= scrollY - pinch.top
      now = Math.min(Math.max((pinch.zoom * spread(e.touches)) / pinch.start, 1), MAX_ZOOM)
      inner.style.setProperty('--zoom', String(now))
      const moved = pointAt(pinch.x, pinch.y)
      el.scrollLeft += (pinch.at.x - moved.x) * now
      window.scrollBy(0, (pinch.at.y - moved.y) * now)
      pinch.left = el.scrollLeft
      pinch.top = scrollY
    }
    const end = () => {
      if (!pinch) return
      pinch = null
      pinching.current = false
      setZoom(now)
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

  return { frame, sheet, zoom, pinching }
}
