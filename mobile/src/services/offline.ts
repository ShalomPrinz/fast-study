import { useSyncExternalStore } from 'react'
import type { Connection } from './connection'
import { GatewayError, SESSION_ENDING, type Gateway } from './gateway'
import { rememberOpened } from './lastOpened'
import {
  groupByCourse,
  lectureOfPath,
  pdfPath,
  textPath,
  type LectureId,
  type LibraryCourse,
  type LibraryLecture,
} from './library'
import {
  lecturesOfKeys,
  pdfKey,
  pdfPathOfKey,
  summaries,
  type PdfCache,
  type SavedLecture,
} from './pdfCache'
import { fetchText, texts, type SummaryTexts } from './summaryText'
import { readTextVersions, type TextVersions } from './textVersions'

// The phone's offline library: the summary PDF and Markdown of every lecture opened or downloaded, kept
// until the user removes them. A download run lives outside any screen, so it outlasts a tab switch.

export interface Copies {
  pdfs: PdfCache
  texts: SummaryTexts
}

const APP: Copies = { pdfs: summaries, texts }

// Copies are best-effort storage until this is granted; a refusal changes nothing here.
const askToPersist = () => void globalThis.navigator?.storage?.persist?.().catch(() => {})

const listeners = new Set<() => void>()
const changed = () => listeners.forEach((listener) => listener())

// Runs `listener` whenever a copy may have been saved or removed: read `phoneCopies` again.
export function onCopiesChanged(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

// The summary PDF of a lecture being opened: from the library at once, else fetched and saved there. Its
// text is saved after it without being waited for. A null `gateway` (offline) only reads. Every screen opens
// through here, so it also marks the course as the last opened one.
export async function openSummary(
  gateway: Gateway | null,
  lecture: SavedLecture,
  copies: Copies = APP,
): Promise<Blob> {
  rememberOpened(lecture.course)
  if (gateway) askToPersist()
  const blob = await copies.pdfs.get(
    lecture,
    gateway && (() => gateway.blob(pdfPath(lecture), 'application/pdf')),
  )
  if (gateway) {
    changed()
    if (lecture.hasSummary) void saveText(gateway, lecture, copies).catch(() => {})
  }
  return blob
}

async function saveText(gateway: Gateway, lecture: LibraryLecture, copies: Copies) {
  const held = await phoneCopies(copies)
  if (!held.pdfPaths.has(pdfPath(lecture))) return
  // Asked again before the write: the lecture may have been removed meanwhile.
  const hasPdf = async () => (await phoneCopies(copies)).pdfPaths.has(pdfPath(lecture))
  // Beside an older PDF a text stays as old as it is: the update brings both.
  if (held.textKeys.has(textPath(lecture)) && savedState(lecture, held) === 'newer') return
  await copies.texts.save(lecture, () => fetchText(gateway, lecture), hasPdf)
  changed()
}

// Downloads one lecture, or brings a saved one up to date, with both files in hand before anything is
// written. `onPdf` gets the PDF first, so it can show even when the phone cannot save it.
export async function downloadLecture(
  gateway: Gateway,
  lecture: LibraryLecture,
  copies: Copies = APP,
  onPdf?: (blob: Blob) => void,
): Promise<void> {
  const { pdfs, texts } = copies
  const { pdf } = lecture
  if (!pdf) throw new Error('the lecture has no summary PDF')
  const listed = { ...lecture, pdf }
  const text = lecture.hasSummary ? await fetchText(gateway, lecture) : null
  if (text !== null && !text.trim()) throw new Error('the summary is empty')
  const blob = await pdfs.read(listed, () => gateway.blob(pdfPath(lecture), 'application/pdf'))
  onPdf?.(blob)
  try {
    // The text first: should the PDF's write fail, the older PDF is still there beside it.
    if (text !== null) await texts.keep(lecture, text, lecture.text)
    await pdfs.keep(listed, blob)
    // No summary.md any more: its old text must not go out beside the new PDF.
    if (text === null) await texts.remove(lecture)
  } catch (err) {
    // With no older PDF either, the text opens nothing.
    const held = await pdfs.keys().catch(() => null)
    const isAlone = held && !held.map(pdfPathOfKey).includes(pdfPath(lecture))
    if (isAlone) await texts.remove(lecture).catch(() => {})
    throw err
  } finally {
    changed()
  }
}

// Works offline. The text goes last, so a removal cut short still lists the lecture.
export async function removeLecture(
  lecture: LectureId,
  { pdfs, texts }: Copies = APP,
): Promise<void> {
  try {
    await pdfs.remove(lecture)
    await texts.remove(lecture)
  } finally {
    changed()
  }
}

// What the phone holds, read once for a whole listing.
export interface PhoneCopies {
  pdfKeys: Set<string>
  pdfPaths: Set<string>
  textKeys: Set<string>
  textVersions: TextVersions
}

export async function phoneCopies({ pdfs, texts }: Copies = APP): Promise<PhoneCopies> {
  const [pdfKeys, textKeys] = await Promise.all([
    pdfs.keys().catch(() => []),
    texts.keys().catch(() => []),
  ])
  return {
    pdfKeys: new Set(pdfKeys),
    pdfPaths: new Set(pdfKeys.map(pdfPathOfKey)),
    textKeys: new Set(textKeys),
    textVersions: readTextVersions(),
  }
}

export type SavedState = 'none' | 'saved' | 'newer'

// Where a lecture of the tree stands: 'newer' when the computer's summary changed since it was saved,
// 'none' while its PDF or its text is still missing here.
export function savedState(lecture: LibraryLecture, copies: PhoneCopies): SavedState {
  const { pdf, text, hasSummary } = lecture
  if (!copies.pdfPaths.has(pdfPath(lecture))) return 'none'
  // The computer is rendering it again, so there is nothing newer to fetch.
  if (!pdf) return 'saved'
  if (!copies.pdfKeys.has(pdfKey({ ...lecture, pdf }))) return 'newer'
  // No version: no summary.md there, or a lecture rebuilt from keys, which cannot tell.
  if (!hasSummary || !text) return 'saved'
  const key = textPath(lecture)
  if (!copies.textKeys.has(key)) return 'none'
  const version = copies.textVersions.get(key)
  return !version || (version.size === text.size && version.mtime === text.mtime)
    ? 'saved'
    : 'newer'
}

// `savedState` of one lecture, for a screen that lists no others.
export async function lectureState(
  lecture: LibraryLecture,
  copies: Copies = APP,
): Promise<SavedState> {
  return savedState(lecture, await phoneCopies(copies))
}

// The tree, with a saved lecture whose PDF the computer is making again pointed at the saved copy.
export function withSavedCopies(
  courses: LibraryCourse[],
  { pdfKeys, textKeys }: PhoneCopies,
): LibraryCourse[] {
  const saved = new Map(lecturesOfKeys([...pdfKeys]).map((copy) => [pdfPath(copy), copy.pdf]))
  const fill = (lecture: LibraryLecture) => {
    const pdf = !lecture.pdf && saved.get(pdfPath(lecture))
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

// Every lecture with a copy on the phone, whether or not the computer still lists it; one left with only
// its text by a removal cut short is included, so it can be removed too.
export function libraryCourses({ pdfKeys, pdfPaths, textKeys }: PhoneCopies): LibraryCourse[] {
  const textOnly = [...textKeys]
    .map(lectureOfPath)
    .filter((lecture) => lecture !== null && !pdfPaths.has(pdfPath(lecture)))
    .map((lecture) => ({ ...lecture!, hasSummary: true, pdf: null, text: null, driveUrl: null }))
  return groupByCourse([...lecturesOfKeys([...pdfKeys]), ...textOnly])
}

export type StopReason = 'finished' | 'stopped' | 'offline' | 'no_space'

export interface OfflineState {
  // The `textPath` of each ticked lecture.
  ticked: ReadonlySet<string>
  // `stopping` once stop was asked, while the current lecture finishes.
  run: { done: number; total: number; stopping: boolean } | null
  // The last run's; null before one ends, while one runs and once the user ticks or unticks.
  outcome: { saved: number; failed: number; reason: StopReason } | null
  // A removal is on.
  removing: boolean
}

export interface Offline {
  state(): OfflineState
  subscribe(listener: () => void): () => void
  tick(lectures: LectureId[], on: boolean): void
  // Downloads these one at a time, unticking each once saved; nothing while a run or removal is on.
  download(lectures: LibraryLecture[]): Promise<void>
  stop(): void
  // Works offline, and answers how many failed; nothing while a run or removal is on.
  remove(lectures: LectureId[]): Promise<number>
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
  }
  const listeners = new Set<() => void>()
  let running = false

  function set(patch: Partial<OfflineState>) {
    state = { ...state, ...patch }
    for (const listener of listeners) listener()
  }

  // The ticking itself, which a run does without clearing the last outcome.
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

    tick: (lectures, on) => mark(lectures, on, { outcome: null }),

    async download(queue) {
      if (running || state.removing || !queue.length) return
      running = true
      askToPersist()
      // A tick on a lecture saved since, by opening it, goes with this.
      set({ outcome: null, ticked: new Set(queue.map(textPath)) })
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
        set({ run: { done, total: queue.length, stopping: false } })
        try {
          await downloadLecture(gateway, lecture, copies)
          saved++
          mark([lecture], false)
        } catch (err) {
          const stop = stopFor(err)
          if (stop) {
            reason = stop
            break
          }
          failed++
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
      if (running || state.removing || !lectures.length) return 0
      set({ removing: true, outcome: null })
      let failed = 0
      for (const lecture of lectures) {
        try {
          await removeLecture(lecture, copies)
        } catch {
          failed++
        }
      }
      set({ removing: false })
      return failed
    },
  }
}

export function useOffline(offline: Offline): OfflineState {
  return useSyncExternalStore(offline.subscribe, offline.state)
}
