import { lectureOfPath, textPath, type FileVersion, type LectureId } from './library'

// The version of `summary.md` each saved text came from, by its `textPath`, in localStorage; null or
// absent when unknown.

export type TextVersions = Map<string, FileVersion | null>

// Phones already hold the record under this name.
const KEY = 'preparedLectures'

const isVersion = (value: unknown): value is FileVersion =>
  typeof (value as FileVersion | null)?.size === 'number' &&
  typeof (value as FileVersion).mtime === 'number'

// A missing, corrupt or unreadable record is an empty one.
export function readTextVersions(): TextVersions {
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

// A record that cannot be written leaves the version unknown, which only costs a later read.
function change(edit: (versions: TextVersions) => void) {
  const versions = readTextVersions()
  edit(versions)
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(versions)))
  } catch {
    // Read again on the next opening.
  }
}

export const recordTextVersion = (lecture: LectureId, version: FileVersion | null) =>
  change((versions) => versions.set(textPath(lecture), version))

export const forgetTextVersion = (lecture: LectureId) =>
  change((versions) => versions.delete(textPath(lecture)))
