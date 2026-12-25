import { GATEWAY_OFFLINE, GatewayError, type Gateway } from './gateway'
import {
  lectureOfPath,
  pdfPath,
  textPath,
  type FileVersion,
  type LectureId,
  type LibraryLecture,
} from './library'
import { readPrepared } from './prepared'

// Summary PDFs kept on the phone, one copy per lecture, keyed by the tree's size and mtime of the PC's
// file: KEEP unprepared ones at most, plus every prepared one (docs/GATEWAY.md).

// A keyed store on the phone; `keys` lists them oldest put first.
export interface CopyStore {
  match(key: string): Promise<Blob | null>
  put(key: string, blob: Blob): Promise<void>
  keys(): Promise<string[]>
  delete(key: string): Promise<void>
}

// Runs a store's writes in turn, so what one checks still holds when it writes.
export function inTurn() {
  let last: Promise<unknown> = Promise.resolve()
  return <T>(write: () => Promise<T>): Promise<T> => {
    const next = last.then(write)
    last = next.catch(() => {})
    return next
  }
}

const VERSION = 'v='
export const KEEP = 100

export function pdfKey(lecture: SavedLecture): string {
  const path = pdfPath(lecture)
  const { size, mtime } = lecture.pdf
  return `${path}${path.includes('?') ? '&' : '?'}${VERSION}${size}-${mtime}`
}

// The lecture path a key was made from, so another version of the same lecture can be found.
export function pdfPathOfKey(key: string): string {
  const mark = key.lastIndexOf(VERSION)
  return mark === -1 ? key : key.slice(0, mark - 1)
}

export type SavedLecture = LibraryLecture & { pdf: FileVersion }

// The lecture and version a key was made from; null for a key of another shape.
function lectureOf(key: string): SavedLecture | null {
  const lecture = lectureOfPath(pdfPathOfKey(key))
  const version = /v=(\d+)-(\d+(?:\.\d+)?)$/.exec(key)
  if (!lecture || !version) return null
  const pdf = { size: Number(version[1]), mtime: Number(version[2]) }
  return { ...lecture, hasSummary: true, pdf, text: null, driveUrl: null }
}

// The lectures that copy keys stand for, as the phone alone knows them.
export function lecturesOfKeys(keys: string[]): SavedLecture[] {
  // A write cut short can leave two versions of a lecture; the later put is the one listed.
  const latest = new Map(keys.map((key) => [pdfPathOfKey(key), key]))
  return [...latest.values()].map(lectureOf).filter((lecture) => lecture !== null)
}

export interface PdfCache {
  // A prepared lecture's copy of any version, else this version from the phone or through `fetch`.
  // A null `fetch` (the desktop is offline) only reads, so the one copy there is is never at risk.
  get(lecture: SavedLecture, fetch: (() => Promise<Blob>) | null): Promise<Blob>
  // The lectures whose PDF is on the phone.
  saved(): Promise<SavedLecture[]>
  // This version's bytes, from the phone or through `fetch`, writing nothing.
  read(lecture: SavedLecture, fetch: () => Promise<Blob>): Promise<Blob>
  // Makes this version the lecture's one copy; unlike `get`, rejects when the store fails.
  keep(lecture: SavedLecture, blob: Blob): Promise<void>
  // Drops every version of the lecture's copy.
  remove(lecture: LectureId): Promise<void>
  keys(): Promise<string[]>
}

export function createPdfCache(store: CopyStore): PdfCache {
  const match = (key: string) => store.match(key).catch(() => null)
  const write = inTurn()

  // Oldest put first.
  const versionsOf = async (lecture: LectureId) => {
    const path = pdfPath(lecture)
    return (await store.keys()).filter((key) => pdfPathOfKey(key) === path)
  }

  const dropOthers = async (lecture: LectureId, key: string) => {
    for (const old of await versionsOf(lecture)) if (old !== key) await store.delete(old)
  }

  // The older versions go only once the new one is in, so a failed write loses nothing.
  async function replace(lecture: SavedLecture, blob: Blob) {
    const key = pdfKey(lecture)
    await store.put(key, blob)
    await dropOthers(lecture, key)
  }

  // Drops the least recently opened unprepared copies of other lectures, leaving room for this one.
  async function trim(lecture: SavedLecture) {
    const prepared = readPrepared()
    const isPrepared = (path: string) => {
      const id = lectureOfPath(path)
      return id !== null && prepared.has(textPath(id))
    }
    const path = pdfPath(lecture)
    const others = (await store.keys()).filter((old) => {
      const own = pdfPathOfKey(old)
      return own !== path && !isPrepared(own)
    })
    const room = isPrepared(path) ? KEEP : KEEP - 1
    for (const old of others.slice(0, Math.max(others.length - room, 0))) await store.delete(old)
  }

  return {
    async get(lecture, fetch) {
      if (readPrepared().has(textPath(lecture))) {
        const latest = (await versionsOf(lecture).catch(() => [])).at(-1)
        const copy = latest ? await match(latest) : null
        if (copy) return copy
      }
      const key = pdfKey(lecture)
      const kept = await match(key)
      if (!fetch) {
        if (kept) return kept
        throw new GatewayError('no copy on the phone', GATEWAY_OFFLINE)
      }
      const blob = kept ?? (await fetch())
      // A full disk or a closed store only costs the next open a fetch.
      try {
        await write(async () => {
          // Prepared while this was fetching: that copy stands.
          const isPrepared = readPrepared().has(textPath(lecture))
          if (isPrepared && (await versionsOf(lecture)).length) return
          await trim(lecture)
          // Cache Storage lists keys in the order they were put, so putting this one again marks it the
          // most recently opened.
          await replace(lecture, blob)
        })
      } catch {
        // Kept nothing more; the PDF still shows.
      }
      return blob
    },

    async saved() {
      return lecturesOfKeys(await store.keys().catch(() => []))
    },

    async read(lecture, fetch) {
      return (await match(pdfKey(lecture))) ?? (await fetch())
    },

    keep: (lecture, blob) =>
      write(async () => {
        // A version already there is not written again, which a nearly full phone could refuse.
        const key = pdfKey(lecture)
        if ((await store.keys()).includes(key)) await dropOthers(lecture, key)
        else await replace(lecture, blob)
      }),

    remove: (lecture) =>
      write(async () => {
        for (const key of await versionsOf(lecture)) await store.delete(key)
      }),

    keys: () => store.keys(),
  }
}

const CACHE_NAME = 'summary-pdfs'
// Cache Storage keys are URLs; this origin never answers, so a key can never be fetched by mistake.
const ORIGIN = 'https://summary-pdf.invalid'

// A cache of the WebView's Cache Storage, which outlives the app's restarts; where it is missing nothing
// is read and a write rejects.
export function cacheStorageStore(name = CACHE_NAME): CopyStore {
  const open = () => (typeof caches === 'undefined' ? Promise.resolve(null) : caches.open(name))
  return {
    async match(key) {
      const res = await (await open())?.match(ORIGIN + key)
      return res ? res.blob() : null
    },
    async put(key, blob) {
      const cache = await open()
      if (!cache) throw new Error('no Cache Storage')
      await cache.put(ORIGIN + key, new Response(blob))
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

export const summaries = createPdfCache(cacheStorageStore())

// A lecture's summary PDF through the phone's one cache, for every screen that opens it. With no
// gateway (the desktop is offline) only a copy on the phone answers.
export function summaryPdf(gateway: Gateway | null, lecture: SavedLecture) {
  return summaries.get(
    lecture,
    gateway && (() => gateway.blob(pdfPath(lecture), 'application/pdf')),
  )
}

export const savedLectures = () => summaries.saved()
