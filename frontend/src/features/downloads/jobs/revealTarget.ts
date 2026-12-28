import { firstFileOnDisk } from '@/shared/utils/lectureFiles'
import type { Course, FileName, Kind } from '@/types'

// A file the lecture holds on disk now, or undefined when it holds none.
export function revealableFile(
  course: string,
  lecture: string,
  kind: Kind,
  courses: Course[],
): FileName | undefined {
  const node = courses.find((c) => c.name === course)
  const nodes = (kind === 'recitation' ? node?.recitations : node?.lectures) ?? []
  const files = nodes.find((l) => l.name === lecture)?.files
  return files && firstFileOnDisk(files)
}

// The launcher refuses a UNC path (`\\host\share`, `//host/share`) as an invalid target.
export function canRevealFolder(folder: string): boolean {
  return !folder.startsWith('\\\\') && !folder.startsWith('//')
}
