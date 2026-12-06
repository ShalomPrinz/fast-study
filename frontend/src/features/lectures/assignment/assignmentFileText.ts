import type { AssignmentFile, InFlightEntry, RunnerStatus } from '@/types'
import { assignmentFileKey } from '@/shared/utils/inFlightKey'
import { extensionOf, materialAttached, type SupportedExtensions } from '@/shared/utils/materials'

// Mirrors the backend's `_EXTRACTED` (docx/pptx/xlsx) plus the txt/md/csv `_convert` handles inline (course/assignment_text.py): text by code, no Gemini.
const CODE_CONVERTED: ReadonlySet<string> = new Set(['txt', 'md', 'csv', 'docx', 'pptx', 'xlsx'])

export const isPdf = (name: string) => extensionOf(name) === 'pdf'
export const convertedByCode = (name: string) => CODE_CONVERTED.has(extensionOf(name))

export type FileTextState = 'transcribing' | 'retrying' | 'failed' | 'ready' | null

/** The file's running Gemini extraction, if any (PDFs only: other types convert inline). */
export function fileRun(
  status: RunnerStatus | null,
  course: string,
  assignment: string,
  name: string,
): InFlightEntry | undefined {
  const key = assignmentFileKey(course, assignment, name)
  return status?.inFlight.find(
    (e) =>
      e.kind === 'assignment_file' && assignmentFileKey(e.course, e.lecture, e.file ?? '') === key,
  )
}

/** What a file row says about its Markdown transcription; null for a switched-off or unsupported file, or one with no text, run or error. */
export function fileTextState(
  status: RunnerStatus | null,
  course: string,
  assignment: string,
  file: AssignmentFile,
  supported: SupportedExtensions,
): FileTextState {
  if (!materialAttached(file, supported)) return null
  const key = assignmentFileKey(course, assignment, file.name)
  if (fileRun(status, course, assignment, file.name)) return 'transcribing'
  const error = status?.errors[key]
  if (error) return error.retry ? 'retrying' : 'failed'
  return file.text_mtime !== null ? 'ready' : null
}

export interface AttachedFileTexts {
  // Attached files with a transcription, whose text goes on the clipboard.
  withText: string[]
  // Attached files with none (failed for good, or from before the feature): the prompt asks the user to attach them.
  withoutText: string[]
  // Any attached file is being transcribed right now (a failure waiting on an auto retry does not count), so the clipboard would be incomplete.
  pending: boolean
}

/** Splits the switched-on supported files by whether their text exists yet. */
export function attachedFileTexts(
  status: RunnerStatus | null,
  course: string,
  assignment: string,
  files: AssignmentFile[],
  supported: SupportedExtensions,
): AttachedFileTexts {
  const out: AttachedFileTexts = { withText: [], withoutText: [], pending: false }
  for (const f of files) {
    if (!materialAttached(f, supported)) continue
    if (fileTextState(status, course, assignment, f, supported) === 'transcribing')
      out.pending = true
    else if (f.text_mtime !== null) out.withText.push(f.name)
    else out.withoutText.push(f.name)
  }
  return out
}

/** Attached code-converted files with no text and no recorded failure: converting them now yields their text. */
export function needsConversion(
  status: RunnerStatus | null,
  course: string,
  assignment: string,
  files: AssignmentFile[],
  supported: SupportedExtensions,
): string[] {
  return files
    .filter(
      (f) =>
        materialAttached(f, supported) &&
        convertedByCode(f.name) &&
        f.text_mtime === null &&
        fileTextState(status, course, assignment, f, supported) !== 'failed',
    )
    .map((f) => f.name)
}
