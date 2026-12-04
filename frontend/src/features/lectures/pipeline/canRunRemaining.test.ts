import { describe, it, expect } from 'vitest'
import type { FileName, FileStatus, MaterialInfo } from '@/types'
import { attachedMaterials } from '@/shared/utils/materials'
import { markRemoved } from '@/shared/utils/lectureProgress'
import { canRunRemaining } from './canRunRemaining'

const FILES: FileName[] = [
  'video.mp4',
  'audio.mp3',
  'transcript.txt',
  'transcript.partial.txt',
  'summary.md',
  'summary.pdf',
  'drive_url.txt',
]

const files = (present: FileName[]): FileStatus =>
  Object.fromEntries(
    FILES.map((f) => [f, { exists: present.includes(f), size: null, mtime: null }]),
  ) as FileStatus

const MATS: MaterialInfo[] = [{ name: 'material.pdf', size: 100, mtime: 1 }]

describe('canRunRemaining', () => {
  it('runs a lecture whose next step has its input', () => {
    expect(canRunRemaining(files(['video.mp4']), [], true)).toBe(true)
    expect(canRunRemaining(files(['video.mp4', 'transcript.txt']), [], true)).toBe(true)
    expect(canRunRemaining(files(['video.mp4', 'audio.mp3', 'transcript.txt']), [], true)).toBe(
      true,
    )
  })

  it('refuses a lecture with no video, whose first step cannot start', () => {
    expect(canRunRemaining(files([]), [], true)).toBe(false)
    expect(canRunRemaining(files(['transcript.txt', 'summary.md']), [], true)).toBe(false)
  })

  it('refuses a complete lecture even with an earlier output missing', () => {
    expect(canRunRemaining(files(['video.mp4', 'summary.md', 'drive_url.txt']), [], true)).toBe(
      false,
    )
    expect(canRunRemaining(files(['video.mp4', 'summary.pdf']), [], false)).toBe(false)
  })

  it('stops at summary.pdf with Drive off', () => {
    const upToPdf = files(['video.mp4', 'audio.mp3', 'transcript.txt', 'summary.md'])
    expect(canRunRemaining(upToPdf, [], false)).toBe(true)
  })

  it('runs a materials-only lecture straight to summarize', () => {
    expect(canRunRemaining(files([]), MATS, true)).toBe(true)
    expect(canRunRemaining(files(['summary.md']), MATS, false)).toBe(true)
    expect(canRunRemaining(files(['summary.md', 'summary.pdf']), MATS, false)).toBe(false)
  })

  it('refuses a lecture with neither a video nor materials', () => {
    expect(canRunRemaining(files([]), [], true)).toBe(false)
  })

  it('keeps a lecture with a video on its normal chain, materials or not', () => {
    expect(canRunRemaining(files(['video.mp4']), MATS, true)).toBe(true)
    expect(canRunRemaining(files(['video.mp4', 'audio.mp3']), MATS, true)).toBe(true)
  })
})

describe('canRunRemaining edge cases', () => {
  it('keeps a lecture with audio but no video on the normal chain', () => {
    expect(canRunRemaining(files(['audio.mp3']), MATS, true)).toBe(true)
  })

  it('resumes at Drive rather than at audio once video and audio were removed', () => {
    const stripped = markRemoved(files(['transcript.txt', 'summary.md', 'summary.pdf']), [
      'video.mp4',
      'audio.mp3',
    ])
    expect(canRunRemaining(stripped, [], true)).toBe(true)
    expect(canRunRemaining(stripped, [], false)).toBe(false)
  })

  it('is not materials-only when every material is switched off or unsupported', () => {
    const only = (mats: MaterialInfo[]) => attachedMaterials(mats, new Set(['pdf']))
    const off = [{ name: 'material.pdf', size: 1, mtime: 1, attach: false }]
    const odd = [{ name: 'material.pptx', size: 1, mtime: 1 }]
    for (const mats of [off, odd]) expect(canRunRemaining(files([]), only(mats), true)).toBe(false)
  })
})
