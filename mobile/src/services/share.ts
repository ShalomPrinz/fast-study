import type { Course } from '@/types'
import type { Gateway } from './gateway'
import { Companion } from './native'

// Share to run: a link shared into the app becomes a download into a course, which the desktop's
// auto-run setting then decides whether to run (downloader/server/docs/DOWNLOAD.md).

export const DOWNLOAD_PATH = '/downloader/download-url'
export const LAST_COURSE_KEY = 'share.lastCourse'

// The first http(s) URL in a share's text; apps often wrap the link in a title or a sentence.
export function linkIn(text: string | null | undefined): string | null {
  const match = text?.match(/https?:\/\/[^\s<>"]+/i)
  return match ? match[0].replace(/[).,;!?'\]]+$/, '') : null
}

// Shared texts as they arrive: the one that opened the app, then each one shared while it runs.
// Nothing happens in a browser, which has no plugin.
export function onShared(listener: (text: string) => void): () => void {
  let stopped = false
  const take = () =>
    Companion.takeShared()
      .then(({ text }) => {
        if (!stopped && text) listener(text)
      })
      .catch(() => {})
  const handle = Companion.addListener('shared', () => void take()).catch(() => null)
  void take()
  return () => {
    stopped = true
    void handle.then((h) => h?.remove())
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

// The next lecture name in the course's own naming: its highest-numbered lecture plus one (in a
// lectures-only course, recitations count too), else `${fallback} 1`.
export function nextLectureName(course: Course | undefined, fallback: string): string {
  const names = [
    ...(course?.lectures ?? []),
    ...(course?.lectures_only ? (course.recitations ?? []) : []),
  ].map((lecture) => lecture.name)
  const latest = names
    .map(numbered)
    .filter((x): x is [string, number] => x !== null)
    .reduce<[string, number] | null>((a, b) => (a && a[1] >= b[1] ? a : b), null)
  return latest ? `${latest[0]} ${latest[1] + 1}` : `${fallback} 1`
}

// Whether the course already holds a lecture of this name, whose video a download replaces.
export function lectureExists(course: Course | undefined, name: string): boolean {
  const wanted = name.trim().toLocaleLowerCase()
  return (course?.lectures ?? []).some((l) => l.name.trim().toLocaleLowerCase() === wanted)
}

export interface StartedDownload {
  jobId: string
  // `course/lecture` in the stored spelling.
  target: string
}

export function startDownload(
  gateway: Gateway,
  args: { url: string; course: string; lecture: string },
): Promise<StartedDownload> {
  return gateway.post<StartedDownload>(DOWNLOAD_PATH, { ...args, kind: 'lecture' })
}
