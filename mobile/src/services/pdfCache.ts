import { GATEWAY_OFFLINE, GatewayError } from './gateway'
import {
  lectureOfPath,
  pdfPath,
  type FileVersion,
  type LectureId,
  type LibraryLecture,
} from './library'

// The summary PDFs of the phone's offline library, one copy per lecture, keyed by the tree's size and
// mtime of the PC's file; only the user removes one (docs/GATEWAY.md).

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
  // The lecture's copy of any version, else this version through `fetch`, saved. A null `fetch` (the
  // desktop is offline) only reads.
  get(lecture: SavedLecture, fetch: (() => Promise<Blob>) | null): Promise<Blob>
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

  async function anyCopy(lecture: LectureId) {
    const latest = (await versionsOf(lecture).catch(() => [])).at(-1)
    return latest ? match(latest) : null
  }

  return {
    async get(lecture, fetch) {
      const copy = await anyCopy(lecture)
      if (copy) return copy
      if (!fetch) throw new GatewayError('no copy on the phone', GATEWAY_OFFLINE)
      const blob = await fetch()
      // A full phone or a closed store only costs the next open a fetch; the PDF still shows.
      await write(async () => {
        // Downloaded while this was fetching: that copy stands.
        if (!(await anyCopy(lecture))) await replace(lecture, blob)
      }).catch(() => {})
      return blob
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
