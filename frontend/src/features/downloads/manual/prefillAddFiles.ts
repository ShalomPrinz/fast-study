import type { Kind } from '@/types'
import { storeTab } from '@/features/downloads/tabs/downloadsTab'
import { updateManualDraft } from './ManualDownloadsContext'

// Points the Downloads page's "File from computer" form at an existing lecture: the next visit to
// Downloads opens on that tab with the course, type and name filled in. Chosen files are kept.
export function prefillAddFiles(course: string, lecture: string, kind: Kind) {
  storeTab('manual')
  updateManualDraft({ source: 'file', course, kind, name: lecture })
}
