import { firstFileOnDisk } from '@/shared/utils/lectureFiles'
import type { FileStatus, SourceAudio } from '@/types'

export interface OpenableFiles {
  // Disk names of what the menu opens; undefined when the lecture holds none on disk.
  video?: string
  audio?: string
  transcript?: string
  // The file "Show in folder" selects.
  folder?: string
}

// What a lecture's files menu can open now. Goes by the disk, never by `progress`, which counts a removed file as there.
export function openableFiles(files: FileStatus, sourceAudio: SourceAudio | null): OpenableFiles {
  const onDisk = (name: keyof FileStatus) => (files[name].exists ? name : undefined)
  // An original audio stands in until audio.mp3 is prepared, and after auto-remove takes it.
  const audio = onDisk('audio.mp3') ?? sourceAudio?.name
  return {
    video: onDisk('video.mp4'),
    audio,
    transcript: onDisk('transcript.txt'),
    folder: onDisk('video.mp4') ?? audio ?? firstFileOnDisk(files),
  }
}
