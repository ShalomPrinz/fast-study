import { GATEWAY_OFFLINE, GatewayError, type Gateway } from './gateway'
import { textPath, type FileVersion, type LectureId, type LibraryLecture } from './library'
import { cacheStorageStore, inTurn, type CopyStore } from './pdfCache'
import { forgetTextVersion, readTextVersions, recordTextVersion } from './textVersions'

// The summaries' Markdown in the phone's offline library, for an AI app: one copy per lecture, with the
// version it came from recorded beside it.

export interface SummaryTexts {
  // The lecture's copy, else through `fetch`, saving nothing; `fetch` is null while the desktop is offline.
  get(lecture: LectureId, fetch: (() => Promise<string>) | null): Promise<string>
  // Saves the text through `fetch` where the phone holds none, or one whose version was never recorded
  // (docs/MIGRATIONS.md at the root), unless `isWanted` says no once it is read.
  save(
    lecture: LibraryLecture,
    fetch: () => Promise<string>,
    isWanted?: () => Promise<boolean>,
  ): Promise<void>
  // Makes this the lecture's text; unlike `get`, rejects when the store fails.
  keep(lecture: LectureId, text: string, version: FileVersion | null): Promise<void>
  remove(lecture: LectureId): Promise<void>
  keys(): Promise<string[]>
}

export function createSummaryTexts(store: CopyStore): SummaryTexts {
  const match = (key: string) => store.match(key).catch(() => null)
  const write = inTurn()

  async function put(lecture: LectureId, text: string, version: FileVersion | null) {
    await store.put(textPath(lecture), new Blob([text], { type: 'text/markdown' }))
    recordTextVersion(lecture, version)
  }

  // The database answers a missing summary with an empty text.
  async function read(fetch: () => Promise<string>) {
    const text = await fetch()
    if (!text.trim()) throw new Error('the summary is empty')
    return text
  }

  // Whether the copy held stands as it is; without a version in the tree there is none to record.
  async function isSettled(lecture: LibraryLecture) {
    if (!(await match(textPath(lecture)))) return false
    return !lecture.text || Boolean(readTextVersions().get(textPath(lecture)))
  }

  return {
    async get(lecture, fetch) {
      const copy = await match(textPath(lecture))
      if (copy) return copy.text()
      if (!fetch) throw new GatewayError('no text on the phone', GATEWAY_OFFLINE)
      return read(fetch)
    },

    async save(lecture, fetch, isWanted = async () => true) {
      if (await isSettled(lecture)) return
      const text = await read(fetch)
      await write(async () => {
        // Downloaded while this was fetching: that copy stands.
        if (await isSettled(lecture)) return
        if (await isWanted()) await put(lecture, text, lecture.text)
      })
    },

    keep: (lecture, text, version) => write(() => put(lecture, text, version)),

    remove: (lecture) =>
      write(async () => {
        await store.delete(textPath(lecture))
        forgetTextVersion(lecture)
      }),

    keys: () => store.keys(),
  }
}

export const texts = createSummaryTexts(cacheStorageStore('summary-texts'))

export async function fetchText(gateway: Gateway, lecture: LectureId): Promise<string> {
  return (await gateway.get<{ content: string }>(textPath(lecture)))?.content ?? ''
}

export function summaryText(gateway: Gateway | null, lecture: LibraryLecture): Promise<string> {
  return texts.get(lecture, gateway && (() => fetchText(gateway, lecture)))
}
