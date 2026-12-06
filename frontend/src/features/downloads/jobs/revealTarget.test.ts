import { describe, it, expect } from 'vitest'
import type { Course, FileInfo, Lecture } from '@/types'
import { canRevealFolder, revealableFile } from './revealTarget'

const EMPTY: FileInfo = { exists: false, size: null, mtime: null }
const PRESENT: FileInfo = { exists: true, size: 1, mtime: 1 }

function lecture(name: string, present: string[]): Lecture {
  const names = [
    'video.mp4',
    'audio.mp3',
    'transcript.txt',
    'transcript.partial.txt',
    'summary.md',
    'summary.pdf',
    'drive_url.txt',
  ]
  return {
    name,
    files: Object.fromEntries(names.map((n) => [n, present.includes(n) ? PRESENT : EMPTY])),
    materials: [],
    removed: [],
  } as unknown as Lecture
}

const courses = [
  {
    name: 'Algebra',
    lectures: [
      lecture('L1', ['video.mp4', 'summary.pdf']),
      lecture('L2', ['transcript.txt', 'summary.pdf']),
      lecture('L3', []),
    ],
    recitations: [lecture('R1', ['audio.mp3'])],
  },
] as unknown as Course[]

describe('revealableFile', () => {
  it('prefers video.mp4, else the next file on disk', () => {
    expect(revealableFile('Algebra', 'L1', 'lecture', courses)).toBe('video.mp4')
    expect(revealableFile('Algebra', 'L2', 'lecture', courses)).toBe('transcript.txt')
    expect(revealableFile('Algebra', 'R1', 'recitation', courses)).toBe('audio.mp3')
  })

  it('is undefined for an empty or missing lecture', () => {
    expect(revealableFile('Algebra', 'L3', 'lecture', courses)).toBeUndefined()
    expect(revealableFile('Algebra', 'R1', 'lecture', courses)).toBeUndefined()
    expect(revealableFile('Nope', 'L1', 'lecture', courses)).toBeUndefined()
  })
})

describe('canRevealFolder', () => {
  it('refuses UNC folders only', () => {
    expect(canRevealFolder('\\\\host\\share\\v')).toBe(false)
    expect(canRevealFolder('//host/share')).toBe(false)
    expect(canRevealFolder('C:\\Videos')).toBe(true)
    expect(canRevealFolder('/home/u/v')).toBe(true)
  })
})
