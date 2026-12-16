import { msg } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'

// What an in-flight step reads as; descriptors, since this table exists before a locale does.
const LABELS: Record<string, MessageDescriptor> = {
  audio: msg`Extracting audio`,
  transcribe: msg`Transcribing`,
  summarize: msg`Summarizing`,
  pdf: msg`Exporting PDF`,
  drive: msg`Uploading to Drive`,
  figures: msg`Cropping the images…`,
  merge_pdf: msg`Merging PDFs`,
  intuition: msg`Intuition Guide`,
  solution: msg`Full Solution`,
  intuition_pdf: msg`Exporting PDF`,
  solution_pdf: msg`Exporting PDF`,
}

// Null for a step this build does not know; the caller shows its raw id.
export function stepLabel(step: string): MessageDescriptor | null {
  return Object.hasOwn(LABELS, step) ? LABELS[step] : null
}

// `m:ss`, or `h:mm:ss` from an hour on.
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = String(total % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`
}
