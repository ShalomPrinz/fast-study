import type { Media } from '@/services/autoDownloader'

export type Scope = 'new' | 'all'

export const SCOPE_KEY = 'fastStudyDownloadsScope'

// New unless the user last chose All; anything unreadable falls back to New.
export function storedScope(raw: string | null): Scope {
  return raw === 'all' ? 'all' : 'new'
}

export function readScope(): Scope {
  try {
    return storedScope(localStorage.getItem(SCOPE_KEY))
  } catch {
    return 'new'
  }
}

export function writeScope(scope: Scope): void {
  try {
    localStorage.setItem(SCOPE_KEY, scope)
  } catch {
    // Storage blocked: the choice lasts this visit only.
  }
}

export const MEDIA_FILTER_KEY = 'fastStudyDownloadsMediaFilter'

const ALL_MEDIA: readonly Media[] = ['video', 'material', 'assignment', 'unknown']

// The chosen media chips: every media unless a readable list says otherwise (an empty list is a real choice).
export function storedMediaFilter(raw: string | null): Set<Media> {
  try {
    const parsed: unknown = JSON.parse(raw ?? 'null')
    if (Array.isArray(parsed)) return new Set(ALL_MEDIA.filter((m) => parsed.includes(m)))
  } catch {
    // Unreadable: every media on.
  }
  return new Set(ALL_MEDIA)
}

export function readMediaFilter(): Set<Media> {
  try {
    return storedMediaFilter(localStorage.getItem(MEDIA_FILTER_KEY))
  } catch {
    return new Set(ALL_MEDIA)
  }
}

export function writeMediaFilter(selected: ReadonlySet<Media>): void {
  try {
    localStorage.setItem(MEDIA_FILTER_KEY, JSON.stringify([...selected]))
  } catch {
    // Storage blocked: the choice lasts this visit only.
  }
}
