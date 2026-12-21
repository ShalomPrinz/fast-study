import { describe, it, expect } from 'vitest'
import type { FileName, FileStatus, MaterialInfo } from '@/types'
import { markRemoved } from '@/shared/utils/lectureProgress'
import { canRunRemaining as run } from './canRunRemaining'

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

const PDF = new Set(['pdf'])
const canRun = (f: FileStatus, m: MaterialInfo[], drive: boolean) => run(f, m, drive, PDF)

describe('canRunRemaining', () => {
  it('runs a lecture whose next step has its input', () => {
    expect(canRun(files(['video.mp4']), [], true)).toBe(true)
    expect(canRun(files(['video.mp4', 'transcript.txt']), [], true)).toBe(true)
    expect(canRun(files(['video.mp4', 'audio.mp3', 'transcript.txt']), [], true)).toBe(true)
  })

  it('refuses a lecture with no video, whose first step cannot start', () => {
    expect(canRun(files([]), [], true)).toBe(false)
    expect(canRun(files(['transcript.txt', 'summary.md']), [], true)).toBe(false)
  })

  it('refuses a complete lecture even with an earlier output missing', () => {
    expect(canRun(files(['video.mp4', 'summary.md', 'drive_url.txt']), [], true)).toBe(false)
    expect(canRun(files(['video.mp4', 'summary.pdf']), [], false)).toBe(false)
  })

  it('stops at summary.pdf with Drive off', () => {
    const upToPdf = files(['video.mp4', 'audio.mp3', 'transcript.txt', 'summary.md'])
    expect(canRun(upToPdf, [], false)).toBe(true)
  })

  it('runs a materials-only lecture straight to summarize', () => {
    expect(canRun(files([]), MATS, true)).toBe(true)
    expect(canRun(files(['summary.md']), MATS, false)).toBe(true)
    expect(canRun(files(['summary.md', 'summary.pdf']), MATS, false)).toBe(false)
  })

  it('refuses a lecture with neither a video nor materials', () => {
    expect(canRun(files([]), [], true)).toBe(false)
  })

  it('keeps a lecture with a video on its normal chain, materials or not', () => {
    expect(canRun(files(['video.mp4']), MATS, true)).toBe(true)
    expect(canRun(files(['video.mp4', 'audio.mp3']), MATS, true)).toBe(true)
  })
})

describe('canRunRemaining edge cases', () => {
  it('keeps a lecture with audio but no video on the normal chain', () => {
    expect(canRun(files(['audio.mp3']), MATS, true)).toBe(true)
  })

  it('resumes at Drive rather than at audio once video and audio were removed', () => {
    const stripped = markRemoved(files(['transcript.txt', 'summary.md', 'summary.pdf']), [
      'video.mp4',
      'audio.mp3',
    ])
    expect(canRun(stripped, [], true)).toBe(true)
    expect(canRun(stripped, [], false)).toBe(false)
  })

  it('is not materials-only when every material is switched off or unsupported', () => {
    const off = [{ name: 'material.pdf', size: 1, mtime: 1, attach: false }]
    const odd = [{ name: 'material.pptx', size: 1, mtime: 1 }]
    for (const mats of [off, odd]) expect(canRun(files([]), mats, true)).toBe(false)
  })
})

describe('canRunRemaining before the support read answers', () => {
  const odd: MaterialInfo[] = [{ name: 'material.pptx', size: 1, mtime: 1 }]

  it('does not count materials while supported is null, but a video still runs', () => {
    expect(run(files([]), MATS, true, null)).toBe(false)
    expect(run(files(['video.mp4']), odd, true, null)).toBe(true)
  })

  it('counts a supported material once loaded, not an unsupported one', () => {
    expect(run(files([]), MATS, true, PDF)).toBe(true)
    expect(run(files([]), odd, true, PDF)).toBe(false)
  })
})

describe('canRunRemaining with an original audio', () => {
  it('runs Prepare audio though there is no video', () => {
    expect(run(files([]), [], true, PDF, true)).toBe(true)
  })

  it('is not materials-only: an audio source with materials still needs its transcript', () => {
    expect(run(files(['audio.mp3']), MATS, true, PDF, true)).toBe(true)
    expect(
      run(
        files(['audio.mp3', 'transcript.txt', 'summary.md', 'summary.pdf']),
        [],
        false,
        PDF,
        true,
      ),
    ).toBe(false)
  })
})
