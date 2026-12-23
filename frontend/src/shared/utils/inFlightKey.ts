import type { StatusKind } from '@/types'

const STATUS_KINDS: string[] = [
  'lecture',
  'recitation',
  'assignment',
  'merged',
  'merged_summary',
  'assignment_file',
]

// Must mirror backend `skey` in backend/pipeline/run_state.py — same delimiter, same order.
export function inFlightKey(course: string, lecture: string, kind: StatusKind) {
  return `${course}||${lecture}||${kind}`
}

// A file's transcription: the `assignment_file` key plus the file, mirroring the backend.
export function assignmentFileKey(course: string, assignment: string, file: string) {
  return `${inFlightKey(course, assignment, 'assignment_file')}||${file}`
}

// The inverse of `inFlightKey` and `assignmentFileKey` (`file` set for the latter); null for a key that is not one (the runner's `runner-crash`).
export function parseInFlightKey(
  key: string,
): { course: string; lecture: string; kind: StatusKind; file?: string } | null {
  const parts = key.split('||')
  if (parts.length !== 3 && parts.length !== 4) return null
  const [course, lecture, kind, file] = parts
  if (!STATUS_KINDS.includes(kind)) return null
  if ((kind === 'assignment_file') !== (parts.length === 4)) return null
  return { course, lecture, kind: kind as StatusKind, ...(file === undefined ? {} : { file }) }
}
