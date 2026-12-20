import {
  SOURCE_AUDIO_EXTS,
  SOURCE_AUDIO_MIME,
  SOURCE_VIDEO_EXTS,
  SOURCE_VIDEO_MIME,
} from '@faststudy/materials/sources'
import { extensionOf } from './materials'

type Named = Pick<File, 'name' | 'type'>

// The shared source list decides, by the name's extension or, for a name with none, the browser's type: a video or audio is a lecture's source, never a material.
function isKind(file: Named, exts: readonly string[], mimes: Readonly<Record<string, string>>) {
  const ext = extensionOf(file.name)
  return exts.includes(ext) || (!ext && Object.values(mimes).includes(file.type))
}
export const isVideoFile = (file: Named) => isKind(file, SOURCE_VIDEO_EXTS, SOURCE_VIDEO_MIME)
export const isAudioFile = (file: Named) => isKind(file, SOURCE_AUDIO_EXTS, SOURCE_AUDIO_MIME)
export const isSourceFile = (file: Named) => isVideoFile(file) || isAudioFile(file)

// Which source route a file takes: its media, or null for a material.
export function sourceMedia(file: Named): 'video' | 'audio' | null {
  return isVideoFile(file) ? 'video' : isAudioFile(file) ? 'audio' : null
}

// An audio's ext for the database: its name's, else the one its browser type maps to.
export function audioExt(file: Named): string {
  const ext = extensionOf(file.name)
  if (SOURCE_AUDIO_EXTS.includes(ext)) return ext
  return SOURCE_AUDIO_EXTS.find((e) => SOURCE_AUDIO_MIME[e] === file.type) ?? ext
}

// A source ext's mime, for a Content-Type.
export const audioMime = (file: Named): string =>
  file.type || SOURCE_AUDIO_MIME[audioExt(file)] || 'audio/mpeg'

// Whether a stored material is really a lecture source (an audio or video saved before sources existed), so "Use as source" applies.
// Temporary migration UI: docs/MIGRATIONS.md "Source-type materials".
export const isSourceMaterial = (m: { name: string }): boolean =>
  sourceMedia({ name: m.name, type: '' }) !== null
