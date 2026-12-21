import type { Course, Kind } from '@/types'
import type { Gateway } from './gateway'
import { Companion, SCAN_CANCELLED, type PhoneFile } from './native'

// Share to run: a link shared into the app becomes a download into a course, and shared or picked
// files an upload (upload.ts); the desktop's auto-run setting then decides whether the pipeline runs
// (downloader/server/docs/DOWNLOAD.md).

// What waits for the send form; `id` tells one share from the next, even of the same text.
export type Share =
  { id: string; kind: 'text'; text: string } | { id: string; kind: 'files'; files: PhoneFile[] }

export const DOWNLOAD_PATH = '/downloader/download-url'
export const LAST_COURSE_KEY = 'share.lastCourse'

// The first http(s) URL in a share's text; apps often wrap the link in a title or a sentence.
export function linkIn(text: string | null | undefined): string | null {
  const match = text?.match(/https?:\/\/[^\s<>"]+/i)
  return match ? match[0].replace(/[).,;!?'\]]+$/, '') : null
}

// Shares as they arrive: the one that opened the app, then each one made while it runs. Nothing
// happens in a browser, which has no plugin.
export function onShared(listener: (share: Share) => void): () => void {
  let stopped = false
  const take = () =>
    Companion.takeShared()
      .then(({ text, files }) => {
        if (stopped) return
        const id = crypto.randomUUID()
        if (files?.length) listener({ id, kind: 'files', files })
        else if (text) listener({ id, kind: 'text', text })
      })
      .catch(() => {})
  const handle = Companion.addListener('shared', () => void take()).catch(() => null)
  void take()
  return () => {
    stopped = true
    void handle.then((h) => h?.remove())
  }
}

// Files chosen in Android's picker, or null when the user backed out.
export async function pickFiles(): Promise<Share | null> {
  try {
    const { files } = await Companion.pickFiles()
    return files.length ? { id: crypto.randomUUID(), kind: 'files', files } : null
  } catch (err) {
    if ((err as { code?: unknown } | null)?.code === SCAN_CANCELLED) return null
    throw err
  }
}

export function lastCourse(): string | null {
  try {
    return localStorage.getItem(LAST_COURSE_KEY)
  } catch {
    return null
  }
}

export function rememberCourse(name: string): void {
  try {
    localStorage.setItem(LAST_COURSE_KEY, name)
  } catch {
    // no storage: the picker just preselects the first course next time
  }
}

// The last used course while it still exists, else the first.
export function preselect(courses: string[], last: string | null): string | null {
  return last !== null && courses.includes(last) ? last : (courses[0] ?? null)
}

// The trailing number of a name and the text before it, e.g. "Lecture 12" → ["Lecture", 12].
function numbered(name: string): [string, number] | null {
  const match = name.trim().match(/^(.*?\S)\s*#?\s*(?<!\d)(\d{1,3})(?:\.\d+)?$/u)
  return match ? [match[1], parseInt(match[2], 10)] : null
}

// The next name in the course's own naming for the kind: its highest number plus one, else
// `${fallback} 1`. A lectures-only course lists its recitations among its lectures, so both count.
export function nextName(course: Course | undefined, kind: Kind, fallback: string): string {
  const items =
    kind === 'recitation'
      ? (course?.recitations ?? [])
      : [...(course?.lectures ?? []), ...(course?.lectures_only ? (course.recitations ?? []) : [])]
  const names = items.map((lecture) => lecture.name)
  const latest = names
    .map(numbered)
    .filter((x): x is [string, number] => x !== null)
    .reduce<[string, number] | null>((a, b) => (a && a[1] >= b[1] ? a : b), null)
  return latest ? `${latest[0]} ${latest[1] + 1}` : `${fallback} 1`
}

// Whether the course already holds one of this kind and name, whose source a new one replaces.
export function lectureExists(course: Course | undefined, kind: Kind, name: string): boolean {
  return findByName(itemsOf(course, kind), name) !== undefined
}

function itemsOf(course: Course | undefined, kind: Kind): readonly { name: string }[] {
  return kind === 'recitation' ? (course?.recitations ?? []) : (course?.lectures ?? [])
}

// The item named `name`: an exact (trimmed) match wins, else a case-insensitive one (NTFS folds case,
// a case-sensitive disk does not), as the desktop's `findByName` does.
export function findByName<T extends { name: string }>(
  items: readonly T[],
  name: string,
): T | undefined {
  const trimmed = name.trim()
  const folded = trimmed.toLocaleLowerCase()
  return (
    items.find((l) => l.name.trim() === trimmed) ??
    items.find((l) => l.name.trim().toLocaleLowerCase() === folded)
  )
}

// The name to send: the existing item's own spelling, else `name` trimmed.
export function canonicalName(course: Course | undefined, kind: Kind, name: string): string {
  return findByName(itemsOf(course, kind), name)?.name ?? name.trim()
}

export interface StartedDownload {
  jobId: string
  // `course/lecture` in the stored spelling.
  target: string
}

export function startDownload(
  gateway: Gateway,
  args: { url: string; course: string; lecture: string; kind: Kind },
): Promise<StartedDownload> {
  return gateway.post<StartedDownload>(DOWNLOAD_PATH, args)
}
