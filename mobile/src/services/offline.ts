import { useSyncExternalStore } from 'react'
import type { Connection } from './connection'
import { GatewayError, SESSION_ENDING, type Gateway } from './gateway'
import {
  lectureOfPath,
  pdfPath,
  textPath,
  type LectureId,
  type LibraryCourse,
  type LibraryLecture,
} from './library'
import { lecturesOfKeys, pdfKey, pdfPathOfKey, summaries, type PdfCache } from './pdfCache'
import { forgetPrepared, markPrepared, readPrepared, type Prepared } from './prepared'
import { fetchText, texts, type SummaryTexts } from './summaryText'

// Lectures saved for offline: their summary PDF and Markdown, kept until the user removes them. The run
// that saves the ticked ones lives outside any screen, so it outlasts a tab switch or a disconnect.

export interface Copies {
  pdfs: PdfCache
  texts: SummaryTexts
}

const APP: Copies = { pdfs: summaries, texts }

// Saves one lecture, or brings a prepared one up to date, with both files in hand before anything is
// written. A lecture that was not prepared stays so when this fails.
export async function prepareLecture(
  gateway: Gateway,
  lecture: LibraryLecture,
  { pdfs, texts }: Copies = APP,
): Promise<void> {
  const { pdf } = lecture
  if (!pdf) throw new Error('the lecture has no summary PDF')
  const listed = { ...lecture, pdf }
  const text = lecture.hasSummary ? await fetchText(gateway, lecture) : null
  if (text !== null && !text.trim()) throw new Error('the summary is empty')
  const blob = await pdfs.read(listed, () => gateway.blob(pdfPath(lecture), 'application/pdf'))

  const before = readPrepared().get(textPath(lecture))
  // Marked first, so no trimming touches the copies; the text's new version only once both are in.
  markPrepared(lecture, before ?? null)
  try {
    // The text first: should the PDF's write fail, the older PDF is still there beside it.
    if (text !== null) await texts.keep(lecture, text)
    await pdfs.keep(listed, blob)
    // No summary.md any more: its old text must not go out beside the new PDF.
    if (text === null) await texts.remove(lecture)
    markPrepared(lecture, text === null ? null : lecture.text)
  } catch (err) {
    if (before === undefined) forgetPrepared(lecture)
    throw err
  }
}

// Works offline. The record goes last, so a failed removal can be tried again.
export async function removeLecture(
  lecture: LectureId,
  { pdfs, texts }: Copies = APP,
): Promise<void> {
  await pdfs.remove(lecture)
  await texts.remove(lecture)
  forgetPrepared(lecture)
}

// What the phone holds, read once for a whole listing.
export interface PhoneCopies {
  prepared: Prepared
  pdfKeys: Set<string>
  pdfPaths: Set<string>
  textKeys: Set<string>
}

export async function phoneCopies({ pdfs, texts }: Copies = APP): Promise<PhoneCopies> {
  const [pdfKeys, textKeys] = await Promise.all([
    pdfs.keys().catch(() => []),
    texts.keys().catch(() => []),
  ])
  return {
    prepared: readPrepared(),
    pdfKeys: new Set(pdfKeys),
    pdfPaths: new Set(pdfKeys.map(pdfPathOfKey)),
    textKeys: new Set(textKeys),
  }
}

export type SavedState = 'none' | 'saved' | 'newer'

// Where a lecture of the tree stands; one only opened, never prepared, is 'none'.
export function savedState(lecture: LibraryLecture, copies: PhoneCopies): SavedState {
  const key = textPath(lecture)
  const version = copies.prepared.get(key)
  if (version === undefined || !copies.pdfPaths.has(pdfPath(lecture))) return 'none'
  const { pdf, text, hasSummary } = lecture
  // The computer is rendering it again, so there is nothing newer to fetch.
  if (!pdf) return 'saved'
  if (!copies.pdfKeys.has(pdfKey({ ...lecture, pdf }))) return 'newer'
  // No version: no summary.md there, or a lecture rebuilt from keys, which cannot tell.
  if (!hasSummary || !text) return 'saved'
  const sameText = version?.size === text.size && version.mtime === text.mtime
  return sameText && copies.textKeys.has(key) ? 'saved' : 'newer'
}

// `savedState` of one lecture, for a screen that lists no others.
export async function lectureState(
  lecture: LibraryLecture,
  copies: Copies = APP,
): Promise<SavedState> {
  return savedState(lecture, await phoneCopies(copies))
}

// The tree, with a prepared lecture whose PDF the computer is making again pointed at the saved copy.
export function withSavedCopies(
  courses: LibraryCourse[],
  { prepared, pdfKeys, textKeys }: PhoneCopies,
): LibraryCourse[] {
  const saved = new Map(lecturesOfKeys([...pdfKeys]).map((copy) => [pdfPath(copy), copy.pdf]))
  const fill = (lecture: LibraryLecture) => {
    const pdf = !lecture.pdf && prepared.has(textPath(lecture)) && saved.get(pdfPath(lecture))
    // No text version: the computer has nothing to compare the copy with yet.
    if (!pdf) return lecture
    return { ...lecture, pdf, text: null, hasSummary: textKeys.has(textPath(lecture)) }
  }
  return courses.map((course) => ({
    ...course,
    lectures: course.lectures.map(fill),
    recitations: course.recitations.map(fill),
  }))
}

// Prepared lectures the tree no longer lists (renamed or deleted on the computer), which only the record
// names; `tree` is every lecture and recitation listed.
export function preparedElsewhere(
  tree: LibraryLecture[],
  { prepared }: Pick<PhoneCopies, 'prepared'>,
): LectureId[] {
  const listed = new Set(tree.map(textPath))
  return [...prepared.keys()]
    .filter((key) => !listed.has(key))
    .map(lectureOfPath)
    .filter((lecture) => lecture !== null)
}

export type StopReason = 'finished' | 'stopped' | 'offline' | 'no_space'

export interface OfflineState {
  // The `textPath` of each ticked lecture.
  ticked: ReadonlySet<string>
  // `stopping` once stop was asked, while the current lecture finishes.
  run: { done: number; total: number; current: LibraryLecture; stopping: boolean } | null
  // The last run's; null before one ends, while one runs and once the user ticks or unticks.
  outcome: { saved: number; failed: number; reason: StopReason } | null
  // A removal is on.
  removing: boolean
  // How many the last removal failed on; 0 once the user ticks, saves or removes again.
  notRemoved: number
  // Grows whenever saved states may have changed: read `phoneCopies` again.
  changes: number
}

export interface Offline {
  state(): OfflineState
  subscribe(listener: () => void): () => void
  tick(lectures: LectureId[], on: boolean): void
  // Saves the ticked ones among `tree`, one at a time, as the tree lists them now; nothing while a run or removal is on.
  save(tree: LibraryLecture[]): Promise<void>
  stop(): void
  // Works offline; nothing while a run or removal is on.
  remove(lectures: LectureId[]): Promise<void>
}

function stopFor(err: unknown): StopReason | null {
  if (err instanceof GatewayError && SESSION_ENDING.includes(err.code)) return 'offline'
  return (err as { name?: unknown } | null)?.name === 'QuotaExceededError' ? 'no_space' : null
}

export function createOffline(
  connection: Pick<Connection, 'gateway'>,
  copies: Copies = APP,
): Offline {
  let state: OfflineState = {
    ticked: new Set(),
    run: null,
    outcome: null,
    removing: false,
    notRemoved: 0,
    changes: 0,
  }
  const listeners = new Set<() => void>()
  let running = false

  function set(patch: Partial<OfflineState>) {
    state = { ...state, ...patch }
    for (const listener of listeners) listener()
  }

  // The ticking itself, which a run and a removal do without clearing the last outcome.
  function mark(lectures: LectureId[], on: boolean, patch?: Partial<OfflineState>) {
    const ticked = new Set(state.ticked)
    for (const lecture of lectures) {
      if (on) ticked.add(textPath(lecture))
      else ticked.delete(textPath(lecture))
    }
    set({ ...patch, ticked })
  }

  return {
    state: () => state,

    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },

    tick: (lectures, on) => mark(lectures, on, { outcome: null, notRemoved: 0 }),

    async save(tree) {
      if (running || state.removing) return
      const queue = tree.filter((lecture) => state.ticked.has(textPath(lecture)))
      if (!queue.length) return
      running = true
      // Saved copies are best-effort storage until this is granted; a refusal changes nothing here.
      void globalThis.navigator?.storage?.persist?.().catch(() => {})
      set({ outcome: null, notRemoved: 0 })
      let done = 0
      let saved = 0
      let failed = 0
      let reason: StopReason = 'finished'
      for (const lecture of queue) {
        if (state.run?.stopping) {
          reason = 'stopped'
          break
        }
        const gateway = connection.gateway()
        if (!gateway) {
          reason = 'offline'
          break
        }
        set({ run: { done, total: queue.length, current: lecture, stopping: false } })
        try {
          await prepareLecture(gateway, lecture, copies)
          saved++
          mark([lecture], false)
        } catch (err) {
          const stop = stopFor(err)
          if (stop) {
            reason = stop
            break
          }
          failed++
        } finally {
          set({ changes: state.changes + 1 })
        }
        done++
      }
      running = false
      set({ run: null, outcome: { saved, failed, reason } })
    },

    stop() {
      if (state.run) set({ run: { ...state.run, stopping: true } })
    },

    async remove(lectures) {
      if (running || state.removing || !lectures.length) return
      set({ removing: true, notRemoved: 0, outcome: null })
      let failed = 0
      for (const lecture of lectures) {
        try {
          await removeLecture(lecture, copies)
          mark([lecture], false)
        } catch {
          failed++
        }
        set({ changes: state.changes + 1 })
      }
      set({ removing: false, notRemoved: failed })
    },
  }
}

export function useOffline(offline: Offline): OfflineState {
  return useSyncExternalStore(offline.subscribe, offline.state)
}
