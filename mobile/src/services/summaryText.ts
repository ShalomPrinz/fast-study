import { GATEWAY_OFFLINE, GatewayError, type Gateway } from './gateway'
import { textPath, type LectureId, type LibraryLecture } from './library'
import { cacheStorageStore, inTurn, KEEP, type CopyStore } from './pdfCache'
import { markPrepared, readPrepared } from './prepared'

// The summaries' Markdown, for an AI app, one copy per lecture. A prepared lecture's answers at once;
// any other is read from the desktop, its copy (KEEP at most) answering when that read fails.

export interface SummaryTexts {
  // `fetch` is null while the desktop is offline.
  get(lecture: LibraryLecture, fetch: (() => Promise<string>) | null): Promise<string>
  // Saves a prepared lecture's text; rejects when the store fails.
  keep(lecture: LectureId, text: string): Promise<void>
  remove(lecture: LectureId): Promise<void>
  keys(): Promise<string[]>
}

export function createSummaryTexts(store: CopyStore): SummaryTexts {
  const match = (key: string) => store.match(key).catch(() => null)
  const write = inTurn()
  const put = (key: string, text: string) =>
    store.put(key, new Blob([text], { type: 'text/markdown' }))

  async function replace({ text: version, ...lecture }: LibraryLecture, text: string) {
    const key = textPath(lecture)
    const prepared = readPrepared()
    // Prepared while this was fetching: that copy stands.
    if (prepared.has(key) && (await match(key))) return
    const others = (await store.keys()).filter((old) => old !== key && !prepared.has(old))
    const room = prepared.has(key) ? KEEP : KEEP - 1
    for (const old of others.slice(0, Math.max(others.length - room, 0))) {
      await store.delete(old)
    }
    await put(key, text)
    // A prepared lecture gets here only when its copy was missing, so the record follows the new one.
    // Read again: a lecture removed meanwhile is not put back.
    if (readPrepared().has(key)) markPrepared(lecture, version)
  }

  // A full disk or a closed store only costs the offline copy.
  const save = (lecture: LibraryLecture, text: string) =>
    write(() => replace(lecture, text)).catch(() => {})

  return {
    async get(lecture, fetch) {
      const key = textPath(lecture)
      if (readPrepared().has(key)) {
        const copy = await match(key)
        if (copy) return copy.text()
      }
      try {
        if (!fetch) throw new GatewayError('no text on the phone', GATEWAY_OFFLINE)
        const text = await fetch()
        // The database answers a missing summary with an empty text.
        if (!text.trim()) throw new Error('the summary is empty')
        await save(lecture, text)
        return text
      } catch (err) {
        const kept = await match(key)
        if (kept) return kept.text()
        throw err
      }
    },
    keep: (lecture, text) => write(() => put(textPath(lecture), text)),
    remove: (lecture) => write(() => store.delete(textPath(lecture))),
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
