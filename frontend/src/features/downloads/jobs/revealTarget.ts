import type { Course, FileName, Kind } from '@/types'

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

// A file the lecture holds on disk now — `video.mp4` first, auto-remove may have deleted it —
// or undefined when it holds none.
export function revealableFile(
  course: string,
  lecture: string,
  kind: Kind,
  courses: Course[],
): FileName | undefined {
  const node = courses.find((c) => c.name === course)
  const nodes = (kind === 'recitation' ? node?.recitations : node?.lectures) ?? []
  const files = nodes.find((l) => l.name === lecture)?.files
  return files && REVEALABLE.find((f) => files[f].exists)
}

// The launcher refuses a UNC path (`\\host\share`, `//host/share`) as an invalid target.
export function canRevealFolder(folder: string): boolean {
  return !folder.startsWith('\\\\') && !folder.startsWith('//')
}
