import { GATEWAY_OFFLINE, GatewayError, type Gateway } from './gateway'
import { textPath, type LibraryLecture } from './library'
import { cacheStorageStore, KEEP, type CopyStore } from './pdfCache'

// The summaries' Markdown, for an AI app. The desktop's is read each time, being small, and saved, one
// copy per lecture and at most KEEP; the saved one answers only when that read fails.

export interface SummaryTexts {
  // `fetch` is null while the desktop is offline.
  get(lecture: LibraryLecture, fetch: (() => Promise<string>) | null): Promise<string>
}

export function createSummaryTexts(store: CopyStore): SummaryTexts {
  // A full disk or a closed store only costs the offline copy.
  async function save(key: string, text: string) {
    try {
      const others = (await store.keys()).filter((old) => old !== key)
      for (const old of others.slice(0, Math.max(others.length - (KEEP - 1), 0))) {
        await store.delete(old)
      }
      await store.put(key, new Blob([text], { type: 'text/markdown' }))
    } catch {
      // Kept nothing more; the text still goes out.
    }
  }

  return {
    async get(lecture, fetch) {
      const key = textPath(lecture)
      try {
        if (!fetch) throw new GatewayError('no text on the phone', GATEWAY_OFFLINE)
        const text = await fetch()
        // The database answers a missing summary with an empty text.
        if (!text.trim()) throw new Error('the summary is empty')
        await save(key, text)
        return text
      } catch (err) {
        const kept = await store.match(key).catch(() => null)
        if (kept) return kept.text()
        throw err
      }
    },
  }
}

const texts = createSummaryTexts(cacheStorageStore('summary-texts'))

export function summaryText(gateway: Gateway | null, lecture: LibraryLecture): Promise<string> {
  return texts.get(
    lecture,
    gateway &&
      (async () => (await gateway.get<{ content: string }>(textPath(lecture)))?.content ?? ''),
  )
}
