import { useSyncExternalStore } from 'react'
import type { LectureId, LibraryLecture } from './library'

// Spots the user marked in a summary's PDF, to come back to: kept on this phone only, so they work offline.

const KEY = 'bookmarks'
export const NOTE_MAX = 80

// A point in the PDF that no zoom, rotation or screen width moves: a page, from 1, and how far down it, 0 to 1.
export interface Spot {
  page: number
  y: number
}

export interface Bookmark extends LectureId, Spot {
  id: string
  note: string
  // When it was made, which orders a row newest first.
  made: number
}

export const sameLecture = (a: LectureId, b: LectureId) =>
  a.course === b.course && a.name === b.name && a.kind === b.kind

function valid(item: unknown): item is Bookmark {
  const b = item as Bookmark
  return (
    typeof b === 'object' &&
    b !== null &&
    typeof b.id === 'string' &&
    typeof b.course === 'string' &&
    typeof b.name === 'string' &&
    (b.kind === 'lecture' || b.kind === 'recitation') &&
    Number.isInteger(b.page) &&
    b.page >= 1 &&
    typeof b.y === 'number' &&
    typeof b.note === 'string' &&
    typeof b.made === 'number'
  )
}

function load(): Bookmark[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    return Array.isArray(saved) ? saved.filter(valid) : []
  } catch {
    return []
  }
}

export interface Bookmarks {
  all(): readonly Bookmark[]
  subscribe(listener: () => void): () => void
  add(lecture: LectureId, spot: Spot): Bookmark
  setNote(id: string, note: string): void
  remove(id: string): void
}

export function createBookmarks(): Bookmarks {
  let list: readonly Bookmark[] = load()
  const listeners = new Set<() => void>()

  function set(next: readonly Bookmark[]) {
    list = next
    try {
      localStorage.setItem(KEY, JSON.stringify(next))
    } catch {
      // a closed store keeps them only for this run of the app
    }
    for (const listener of listeners) listener()
  }

  return {
    all: () => list,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    add({ course, name, kind }, { page, y }) {
      const made = Date.now()
      const bookmark: Bookmark = {
        id: `${made}-${Math.random().toString(36).slice(2, 8)}`,
        course,
        name,
        kind,
        page: Math.max(1, Math.round(page)),
        y: Math.min(Math.max(y, 0), 1),
        note: '',
        made,
      }
      set([...list, bookmark])
      return bookmark
    },
    setNote(id, note) {
      set(list.map((b) => (b.id === id ? { ...b, note: note.slice(0, NOTE_MAX) } : b)))
    },
    remove(id) {
      set(list.filter((b) => b.id !== id))
    },
  }
}

// One store for the app: nothing but this phone's storage is behind it.
export const bookmarks = createBookmarks()

export function useBookmarks(store: Bookmarks = bookmarks): readonly Bookmark[] {
  return useSyncExternalStore(store.subscribe, store.all)
}

export interface Placed {
  bookmark: Bookmark
  lecture: LibraryLecture
}

// The bookmarks of these lectures that can open, newest first: a lecture with no PDF, or not listed here (gone
// from the computer, or not saved while offline), shows none.
export function placedIn(all: readonly Bookmark[], lectures: LibraryLecture[]): Placed[] {
  return all
    .flatMap((bookmark) => {
      const lecture = lectures.find((l) => sameLecture(l, bookmark))
      return lecture?.pdf ? [{ bookmark, lecture }] : []
    })
    .sort((a, b) => b.bookmark.made - a.bookmark.made)
}

// The page a spot opens at in a PDF of `pages` pages: a remade PDF can be shorter.
export const pageIn = (spot: Spot, pages: number) => Math.min(Math.max(spot.page, 1), pages)
