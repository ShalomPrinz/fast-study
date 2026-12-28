import type { FileName, FileStatus } from '@/types'

// Pipeline order: the first file a lecture still holds is the one worth revealing.
const REVEALABLE: FileName[] = [
  'video.mp4',
  'audio.mp3',
  'transcript.txt',
  'transcript.partial.txt',
  'summary.md',
  'summary.pdf',
  'drive_url.txt',
]

// The first file on disk now, `video.mp4` first (auto-remove may have deleted it), or undefined for none.
export function firstFileOnDisk(files: FileStatus): FileName | undefined {
  return REVEALABLE.find((f) => files[f].exists)
}
