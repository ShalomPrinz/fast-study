import { describe, it, expect } from 'vitest'
import { RequestError } from '@/services/http'
import { isSourceMaterial } from '@/shared/utils/sources'
import { needsReplaceConfirm, useAsSourceLocked } from './useAsSource'

describe('Use as source', () => {
  it('shows for audio and video materials only', () => {
    for (const name of ['material.mp3', 'material.2.M4A', 'material.mp4', 'material.weba'])
      expect(isSourceMaterial({ name })).toBe(true)
    for (const name of ['material.pdf', 'material.docx', 'material.webm', 'material'])
      expect(isSourceMaterial({ name })).toBe(false)
  })

  it('asks to confirm only for a source_exists refusal', () => {
    expect(needsReplaceConfirm(new RequestError('x', 'source_exists', { file: 'video.mp4' }))).toBe(
      true,
    )
    expect(needsReplaceConfirm(new RequestError('x', 'file_locked', {}))).toBe(false)
    expect(needsReplaceConfirm(new Error('boom'))).toBe(false)
  })

  it('is locked while the lecture is in flight or queued, not for another lecture', () => {
    const e = { course: 'c', lecture: 'l', kind: 'lecture' as const }
    const run = (inFlight: unknown[], queue: unknown[]) =>
      ({ inFlight, queue, overviewRunning: [] }) as never
    expect(useAsSourceLocked(run([e], []), 'c', 'l', 'lecture')).toBe(true)
    expect(useAsSourceLocked(run([], [e]), 'c', 'l', 'lecture')).toBe(true)
    expect(useAsSourceLocked(run([e], []), 'c', 'other', 'lecture')).toBe(false)
    expect(useAsSourceLocked(null, 'c', 'l', 'lecture')).toBe(false)
  })
})
