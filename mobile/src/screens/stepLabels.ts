import { msg } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'

// What an in-flight step reads as; descriptors, since this table exists before a locale does.
const LABELS: Record<string, MessageDescriptor> = {
  audio: msg`Extracting audio`,
  prepare: msg`Preparing audio`,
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

// A size in decimal units, as Android's file pickers show them.
export function formatBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let unit = 0
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000
    unit++
  }
  return `${unit === 0 || value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
}
