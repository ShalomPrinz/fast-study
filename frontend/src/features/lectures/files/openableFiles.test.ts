import { describe, expect, it } from 'vitest'
import type { FileName, FileStatus, SourceAudio } from '@/types'
import { openableFiles } from './openableFiles'

const NAMES: FileName[] = [
  'video.mp4',
  'audio.mp3',
  'transcript.txt',
  'transcript.partial.txt',
  'summary.md',
  'summary.pdf',
  'drive_url.txt',
]

const onDisk = (...present: FileName[]) =>
  Object.fromEntries(
    NAMES.map((n) => [n, { exists: present.includes(n), size: null, mtime: null }]),
  ) as unknown as FileStatus

const SOURCE: SourceAudio = { name: 'source_audio.m4a', ext: 'm4a', size: 1, mtime: 1 }

describe('openableFiles', () => {
  it('offers each file on disk and shows the video in its folder', () => {
    expect(openableFiles(onDisk('video.mp4', 'audio.mp3', 'transcript.txt'), null)).toEqual({
      video: 'video.mp4',
      audio: 'audio.mp3',
      transcript: 'transcript.txt',
      folder: 'video.mp4',
    })
  })

  it('leaves out a video and audio that were removed', () => {
    expect(openableFiles(onDisk('transcript.txt', 'summary.md'), null)).toEqual({
      video: undefined,
      audio: undefined,
      transcript: 'transcript.txt',
      folder: 'transcript.txt',
    })
  })

  it('opens the prepared audio, and the original one while there is none', () => {
    expect(openableFiles(onDisk('audio.mp3'), SOURCE).audio).toBe('audio.mp3')
    expect(openableFiles(onDisk(), SOURCE)).toMatchObject({
      audio: 'source_audio.m4a',
      folder: 'source_audio.m4a',
    })
  })

  it('does not offer a partial transcript as the transcript', () => {
    const files = openableFiles(onDisk('transcript.partial.txt'), null)
    expect(files.transcript).toBeUndefined()
    expect(files.folder).toBe('transcript.partial.txt')
  })

  it('has no folder to show for a lecture with no file', () => {
    expect(openableFiles(onDisk(), null).folder).toBeUndefined()
  })
})
