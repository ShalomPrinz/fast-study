import { GATEWAY_OFFLINE, GatewayError, type Gateway } from './gateway'
import { lectureOfPath, pdfPath, type LibraryLecture, type PdfVersion } from './library'

// Summary PDFs kept on the phone, one copy per lecture, keyed by the tree's size and mtime of the
// PC's file. Only opening a lecture checks its copy against the tree: a changed PDF has a new key, so
// it is fetched once and the older copy is dropped. At most KEEP copies stay, the least recently
// opened going first, so renamed or deleted lectures fall out. A key names its lecture and version, so
// the keys alone list what the phone can open while the desktop is offline.

// A keyed store on the phone; `keys` lists them oldest put first.
export interface CopyStore {
  match(key: string): Promise<Blob | null>
  put(key: string, blob: Blob): Promise<void>
  keys(): Promise<string[]>
  delete(key: string): Promise<void>
}

const VERSION = 'v='
export const KEEP = 100

function keyOf(path: string, version: PdfVersion): string {
  return `${path}${path.includes('?') ? '&' : '?'}${VERSION}${version.size}-${version.mtime}`
}

// The lecture path a key was made from, so another version of the same lecture can be found.
function pathOf(key: string): string {
  const mark = key.lastIndexOf(VERSION)
  return mark === -1 ? key : key.slice(0, mark - 1)
}

type SavedLecture = LibraryLecture & { pdf: PdfVersion }

// The lecture and version a key was made from; null for a key of another shape.
function lectureOf(key: string): SavedLecture | null {
  const lecture = lectureOfPath(pathOf(key))
  const version = /v=(\d+)-(\d+(?:\.\d+)?)$/.exec(key)
  if (!lecture || !version) return null
  const pdf = { size: Number(version[1]), mtime: Number(version[2]) }
  return { ...lecture, hasSummary: true, pdf, driveUrl: null }
}

export interface PdfCache {
  // The lecture's summary PDF, from the phone when this version is there, else through `fetch`; a null
  // `fetch` (the desktop is offline) only reads, so the one copy there is is never at risk.
  get(lecture: SavedLecture, fetch: (() => Promise<Blob>) | null): Promise<Blob>
  // The lectures whose PDF is on the phone.
  saved(): Promise<SavedLecture[]>
}

export function createPdfCache(store: CopyStore): PdfCache {
  return {
    async get(lecture, fetch) {
      const path = pdfPath(lecture)
      const key = keyOf(path, lecture.pdf)
      const kept = await store.match(key).catch(() => null)
      if (!fetch) {
        if (kept) return kept
        throw new GatewayError('no copy on the phone', GATEWAY_OFFLINE)
      }
      const blob = kept ?? (await fetch())
      // A full disk or a closed store only costs the next open a fetch.
      try {
        // Cache Storage lists keys in the order they were put, so putting this one again marks it the
        // most recently opened.
        const others = (await store.keys()).filter((old) => old !== key)
        const stale = others.filter((old) => pathOf(old) === path)
        const rest = others.filter((old) => pathOf(old) !== path)
        for (const old of [...stale, ...rest.slice(0, Math.max(rest.length - (KEEP - 1), 0))]) {
          await store.delete(old)
        }
        // Put replaces a kept copy and moves it last, so the copy is never gone while it is saved again.
        await store.put(key, blob)
      } catch {
        // Kept nothing more; the PDF still shows.
      }
      return blob
    },

    async saved() {
      const keys = await store.keys().catch(() => [])
      return keys.map(lectureOf).filter((lecture) => lecture !== null)
    },
  }
}

const CACHE_NAME = 'summary-pdfs'
// Cache Storage keys are URLs; this origin never answers, so a key can never be fetched by mistake.
const ORIGIN = 'https://summary-pdf.invalid'

// A cache of the WebView's Cache Storage, which outlives the app's restarts; nothing is kept where it is missing.
export function cacheStorageStore(name = CACHE_NAME): CopyStore {
  const open = () => (typeof caches === 'undefined' ? Promise.resolve(null) : caches.open(name))
  return {
    async match(key) {
      const res = await (await open())?.match(ORIGIN + key)
      return res ? res.blob() : null
    },
    async put(key, blob) {
      await (await open())?.put(ORIGIN + key, new Response(blob))
    },
    async keys() {
      const cache = await open()
      if (!cache) return []
      return (await cache.keys()).map((req) => req.url.slice(ORIGIN.length))
    },
    async delete(key) {
      await (await open())?.delete(ORIGIN + key)
    },
  }
}

const summaries = createPdfCache(cacheStorageStore())

// A lecture's summary PDF through the phone's one cache, for every screen that opens it. With no
// gateway (the desktop is offline) only a copy on the phone answers.
export function summaryPdf(gateway: Gateway | null, lecture: SavedLecture) {
  return summaries.get(
    lecture,
    gateway && (() => gateway.blob(pdfPath(lecture), 'application/pdf')),
  )
}

export const savedLectures = () => summaries.saved()
