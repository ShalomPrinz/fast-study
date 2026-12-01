import { describe, it, expect } from 'vitest'
import type { FileStatus, FileInfo, InFlightEntry } from '@/types'
import {
  canUpdatePdf,
  diskChange,
  freshPdfLanded,
  pdfGenerating,
  updatePdfDisabled,
  updatePdfReason,
} from './summaryBuffer'

const info = (over: Partial<FileInfo> = {}): FileInfo => ({
  exists: false,
  size: null,
  mtime: null,
  ...over,
})

function files(pdf: Partial<FileInfo>, md: Partial<FileInfo>): FileStatus {
  return {
    'video.mp4': info(),
    'audio.mp3': info(),
    'transcript.txt': info(),
    'transcript.partial.txt': info(),
    'summary.md': info(md),
    'summary.pdf': info(pdf),
    'drive_url.txt': info(),
  } as FileStatus
}

describe('diskChange', () => {
  it('ignores a read that matches what the buffer came from — our own save echoing back', () => {
    expect(diskChange('edited', 'a', 'a')).toBe('none')
  })

  it('reloads a clean buffer when another writer changed the file', () => {
    expect(diskChange('a', 'a', 'b')).toBe('reload')
  })

  it('reloads when the edits already equal the new disk content', () => {
    expect(diskChange('b', 'a', 'b')).toBe('reload')
  })

  it('never replaces an edited buffer that disagrees with disk', () => {
    expect(diskChange('mine', 'a', 'theirs')).toBe('conflict')
  })
})

describe('canUpdatePdf', () => {
  const current = files({ exists: true, mtime: 200 }, { exists: true, mtime: 100 })

  it('refuses an empty buffer, even with no PDF yet', () => {
    expect(canUpdatePdf('', true, files({}, {}))).toBe(false)
  })

  it('refuses a whitespace-only buffer', () => {
    expect(canUpdatePdf(' \n\t', true, current)).toBe(false)
  })

  it('accepts an edited buffer', () => {
    expect(canUpdatePdf('# x', true, current)).toBe(true)
  })

  it('accepts a clean buffer whose PDF is missing', () => {
    expect(canUpdatePdf('# x', false, files({}, { exists: true, mtime: 100 }))).toBe(true)
  })

  it('has nothing to do for a clean buffer with a current PDF', () => {
    expect(canUpdatePdf('# x', false, current)).toBe(false)
  })
})

describe('pdfGenerating', () => {
  const entry = (step: string): InFlightEntry => ({
    course: 'c',
    lecture: 'l',
    kind: 'lecture',
    step,
    startedAt: '2026-01-01T00:00:00Z',
  })

  it('is generating while the view runs its own save cycle', () => {
    expect(pdfGenerating(true, null)).toBe(true)
  })

  it('is generating when the runner reports the pdf step — a reload mid-render', () => {
    expect(pdfGenerating(false, entry('pdf'))).toBe(true)
  })

  it('ignores other steps in flight on the lecture', () => {
    expect(pdfGenerating(false, entry('summarize'))).toBe(false)
  })

  it('is idle with nothing running', () => {
    expect(pdfGenerating(false, null)).toBe(false)
  })
})

describe('updatePdfDisabled', () => {
  const ready = {
    canUpdate: true,
    generating: false,
    inflight: false,
    loading: false,
    diskConflict: false,
  }

  it('is enabled when there is work and nothing blocks it', () => {
    expect(updatePdfDisabled(ready)).toBe(false)
  })

  it('is disabled while any step holds the lecture', () => {
    expect(updatePdfDisabled({ ...ready, inflight: true })).toBe(true)
  })

  it('is disabled with nothing to update, while generating, loading or in conflict', () => {
    expect(updatePdfDisabled({ ...ready, canUpdate: false })).toBe(true)
    expect(updatePdfDisabled({ ...ready, generating: true })).toBe(true)
    expect(updatePdfDisabled({ ...ready, loading: true })).toBe(true)
    expect(updatePdfDisabled({ ...ready, diskConflict: true })).toBe(true)
  })
})

describe('updatePdfReason', () => {
  const base = {
    inflight: false,
    generating: false,
    blank: false,
    canUpdate: true,
    loading: false,
    diskConflict: false,
  }

  it('says another run holds the lecture only when this view is not generating', () => {
    expect(updatePdfReason({ ...base, inflight: true })).toBe('busy')
    expect(updatePdfReason({ ...base, inflight: true, generating: true })).toBeNull()
  })

  it('names the conflict and the load, each before the buffer state', () => {
    expect(updatePdfReason({ ...base, diskConflict: true })).toBe('conflict')
    expect(updatePdfReason({ ...base, loading: true, canUpdate: false })).toBe('loading')
    expect(updatePdfReason({ ...base, diskConflict: true, generating: true })).toBeNull()
  })

  it('names an empty buffer before an up-to-date PDF', () => {
    expect(updatePdfReason({ ...base, blank: true, canUpdate: false })).toBe('blank')
    expect(updatePdfReason({ ...base, canUpdate: false })).toBe('current')
    expect(updatePdfReason(base)).toBeNull()
  })
})

describe('freshPdfLanded', () => {
  it('ignores the old PDF the backend has not deleted yet', () => {
    expect(freshPdfLanded(info({ exists: true, mtime: 100 }), 100)).toBe(false)
  })

  it('waits while the PDF is missing', () => {
    expect(freshPdfLanded(info(), 100)).toBe(false)
  })

  it('takes a PDF with a new mtime, or any PDF when there was none', () => {
    expect(freshPdfLanded(info({ exists: true, mtime: 200 }), 100)).toBe(true)
    expect(freshPdfLanded(info({ exists: true, mtime: 200 }), null)).toBe(true)
  })
})
