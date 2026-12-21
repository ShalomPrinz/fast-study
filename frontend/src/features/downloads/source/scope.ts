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

export const MEDIA_HIDDEN_KEY = 'fastStudyDownloadsMediaHidden'

const ALL_MEDIA: readonly Media[] = ['video', 'audio', 'material', 'assignment', 'unknown']

// The chosen media chips. Storage holds the hidden media, so a media added later shows by default.
export function storedMediaFilter(raw: string | null): Set<Media> {
  try {
    const parsed: unknown = JSON.parse(raw ?? 'null')
    if (Array.isArray(parsed)) return new Set(ALL_MEDIA.filter((m) => !parsed.includes(m)))
  } catch {
    // Unreadable: every media on.
  }
  return new Set(ALL_MEDIA)
}

const LEGACY_MEDIA_KEY = 'fastStudyDownloadsMediaFilter'
const LEGACY_MEDIA: readonly Media[] = ['video', 'material', 'assignment', 'unknown']

// Migration (docs/MIGRATIONS.md): the old key held the selected media, from before audio existed.
function migrateLegacyMediaFilter(): Set<Media> | null {
  const parsed: unknown = JSON.parse(localStorage.getItem(LEGACY_MEDIA_KEY) ?? 'null')
  if (!Array.isArray(parsed)) return null
  const hidden = LEGACY_MEDIA.filter((m) => !parsed.includes(m))
  localStorage.setItem(MEDIA_HIDDEN_KEY, JSON.stringify(hidden))
  localStorage.removeItem(LEGACY_MEDIA_KEY)
  return storedMediaFilter(JSON.stringify(hidden))
}

export function readMediaFilter(): Set<Media> {
  try {
    const raw = localStorage.getItem(MEDIA_HIDDEN_KEY)
    if (raw === null) {
      try {
        const migrated = migrateLegacyMediaFilter()
        if (migrated) return migrated
      } catch {
        // Unreadable old value: every media on.
      }
    }
    return storedMediaFilter(raw)
  } catch {
    return new Set(ALL_MEDIA)
  }
}

export function writeMediaFilter(selected: ReadonlySet<Media>): void {
  try {
    localStorage.setItem(
      MEDIA_HIDDEN_KEY,
      JSON.stringify(ALL_MEDIA.filter((m) => !selected.has(m))),
    )
  } catch {
    // Storage blocked: the choice lasts this visit only.
  }
}
