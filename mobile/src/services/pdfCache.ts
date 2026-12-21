import type { Gateway } from './gateway'
import { pdfPath, type LibraryLecture, type PdfVersion } from './library'

// Summary PDFs kept on the phone, one copy per lecture, keyed by the tree's size and mtime of the
// PC's file. Only opening a lecture checks its copy against the tree: a changed PDF has a new key, so
// it is fetched once and the older copy is dropped. At most KEEP copies stay, the least recently
// opened going first, so renamed or deleted lectures fall out.

export interface PdfStore {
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

export interface PdfCache {
  // The lecture's summary PDF, from the phone when this version is there, else through `fetch`.
  get(lecture: LibraryLecture & { pdf: PdfVersion }, fetch: () => Promise<Blob>): Promise<Blob>
}

export function createPdfCache(store: PdfStore): PdfCache {
  return {
    async get(lecture, fetch) {
      const path = pdfPath(lecture)
      const key = keyOf(path, lecture.pdf)
      const kept = await store.match(key).catch(() => null)
      const blob = kept ?? (await fetch())
      // A full disk or a closed store only costs the next open a fetch.
      try {
        // Cache Storage lists keys in the order they were put, so putting this one again, last,
        // marks it the most recently opened.
        const others = (await store.keys()).filter((old) => old !== key)
        const stale = others.filter((old) => pathOf(old) === path)
        const rest = others.filter((old) => pathOf(old) !== path)
        for (const old of [...stale, ...rest.slice(0, Math.max(rest.length - (KEEP - 1), 0))]) {
          await store.delete(old)
        }
        if (kept) await store.delete(key)
        await store.put(key, blob)
      } catch {
        // Kept nothing more; the PDF still shows.
      }
      return blob
    },
  }
}

const CACHE_NAME = 'summary-pdfs'
// Cache Storage keys are URLs; this origin never answers, so a key can never be fetched by mistake.
const ORIGIN = 'https://summary-pdf.invalid'

// The WebView's Cache Storage, which outlives the app's restarts; nothing is kept where it is missing.
export function cacheStorageStore(): PdfStore {
  const open = () =>
    typeof caches === 'undefined' ? Promise.resolve(null) : caches.open(CACHE_NAME)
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

// A lecture's summary PDF through the phone's one cache, for every screen that opens it.
export function summaryPdf(gateway: Gateway, lecture: LibraryLecture & { pdf: PdfVersion }) {
  return summaries.get(lecture, () => gateway.blob(pdfPath(lecture), 'application/pdf'))
}
