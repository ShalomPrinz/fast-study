import { lectureOfPath, textPath, type FileVersion, type LectureId } from './library'

// The lectures the user saved for offline, which the copy stores never trim, in localStorage. Each maps
// its `textPath` to the version of `summary.md` its saved text came from, null when unknown or none.

export type Prepared = Map<string, FileVersion | null>

const KEY = 'preparedLectures'

const isVersion = (value: unknown): value is FileVersion =>
  typeof (value as FileVersion | null)?.size === 'number' &&
  typeof (value as FileVersion).mtime === 'number'

// A missing, corrupt or unreadable record is an empty one.
export function readPrepared(): Prepared {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return new Map()
    return new Map(
      Object.entries(stored)
        .filter(([key]) => lectureOfPath(key))
        .map(([key, version]) => [key, isVersion(version) ? version : null]),
    )
  } catch {
    return new Map()
  }
}

const write = (prepared: Prepared) =>
  localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(prepared)))

// Both throw when the record cannot be written.
export function markPrepared(lecture: LectureId, text: FileVersion | null): void {
  write(readPrepared().set(textPath(lecture), text))
}

export function forgetPrepared(lecture: LectureId): void {
  const prepared = readPrepared()
  if (prepared.delete(textPath(lecture))) write(prepared)
}
