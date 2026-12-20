import { describe, it, expect } from 'vitest'
import type { FileName, FileStatus } from '@/types'
import { PIPELINE, STEP_FILE, STEP_SET, stageOf, stepPosition, visiblePipeline } from './pipeline'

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

describe('visiblePipeline', () => {
  it('keeps every stage with Drive on', () => {
    expect(visiblePipeline(true, files([]))).toEqual(PIPELINE)
  })

  it('drops the Drive stage with Drive off', () => {
    const stages = visiblePipeline(false, files(['summary.pdf']))
    expect(stages.map((s) => s.file)).not.toContain('drive_url.txt')
    expect(stages).toHaveLength(PIPELINE.length - 1)
  })

  it('keeps the Drive stage with Drive off once the lecture was uploaded', () => {
    expect(visiblePipeline(false, files(['summary.pdf', 'drive_url.txt']))).toEqual(PIPELINE)
  })
})

describe('visiblePipeline with an original audio', () => {
  it('shows Prepare audio in place of Video and Extract audio, never both', () => {
    const steps = visiblePipeline(true, files([]), true).map((s) => s.step ?? s.file)
    expect(steps).toEqual(['prepare', 'transcribe', 'summarize', 'pdf', 'drive'])
    expect(visiblePipeline(true, files([])).map((s) => s.step)).not.toContain('prepare')
  })

  it('gives prepare its own step in the lookups, filling the audio slot', () => {
    expect(STEP_SET.has('prepare')).toBe(true)
    expect(STEP_FILE.prepare).toBe('audio.mp3')
    expect(stageOf('prepare')?.step).toBe('prepare')
    expect(stepPosition(visiblePipeline(true, files([]), true), 'prepare')).toEqual({
      number: 1,
      count: 5,
    })
  })
})

describe('stepPosition', () => {
  it('numbers steps without counting the video', () => {
    expect(stepPosition(PIPELINE, 'audio')).toEqual({ number: 1, count: 5 })
    expect(stepPosition(PIPELINE, 'transcribe')).toEqual({ number: 2, count: 5 })
  })

  it('counts only the steps a lecture shows', () => {
    const stages = visiblePipeline(false, files(['video.mp4']))
    expect(stepPosition(stages, 'summarize')).toEqual({ number: 3, count: 4 })
    expect(stepPosition(stages, 'drive')).toBeNull()
  })
})
