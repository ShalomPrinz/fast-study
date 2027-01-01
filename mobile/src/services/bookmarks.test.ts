import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createBookmarks, pageIn, placedIn } from './bookmarks'
import type { LectureId, LibraryLecture } from './library'

const local = new Map<string, string>()
beforeEach(() => {
  local.clear()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => local.get(key) ?? null,
    setItem: (key: string, value: string) => void local.set(key, value),
  })
})

const ONE: LectureId = { course: 'Calc 1', name: 'L1', kind: 'lecture' }
const lectureOf = (id: LectureId, pdf = true): LibraryLecture => ({
  ...id,
  hasSummary: true,
  pdf: pdf ? { size: 1, mtime: 1 } : null,
  text: null,
  driveUrl: null,
})

describe('bookmarks', () => {
  it('keeps a spot, its note and its removal across a restart', () => {
    const first = createBookmarks()
    const made = first.add(ONE, { page: 3, y: 0.4 })
    first.setNote(made.id, 'proof')
    const again = createBookmarks()
    expect(again.all()).toMatchObject([{ ...ONE, page: 3, y: 0.4, note: 'proof' }])
    again.remove(made.id)
    expect(createBookmarks().all()).toEqual([])
  })

  it('holds a spot inside its page and a note to its length', () => {
    const store = createBookmarks()
    const made = store.add(ONE, { page: 0, y: 1.3 })
    store.setNote(made.id, 'x'.repeat(200))
    expect(store.all()[0]).toMatchObject({ page: 1, y: 1 })
    expect(store.all()[0].note).toHaveLength(80)
  })

  it('tells its listeners of each change', () => {
    const store = createBookmarks()
    const heard = vi.fn()
    const stop = store.subscribe(heard)
    store.remove(store.add(ONE, { page: 1, y: 0 }).id)
    stop()
    store.add(ONE, { page: 1, y: 0 })
    expect(heard).toHaveBeenCalledTimes(2)
  })

  it('reads nothing from a store that holds something else', () => {
    local.set('bookmarks', '{"not":"a list"}')
    expect(createBookmarks().all()).toEqual([])
    local.set('bookmarks', '[{"id":1}, null]')
    expect(createBookmarks().all()).toEqual([])
  })
})

describe('placedIn', () => {
  it('lists the ones of lectures that can open, newest first', () => {
    const store = createBookmarks()
    vi.spyOn(Date, 'now').mockReturnValueOnce(1).mockReturnValueOnce(2).mockReturnValueOnce(3)
    const old = store.add(ONE, { page: 1, y: 0 })
    const recent = store.add(ONE, { page: 2, y: 0 })
    store.add({ ...ONE, name: 'L2' }, { page: 1, y: 0 })
    const recitation = { ...ONE, kind: 'recitation' as const }
    store.add(recitation, { page: 1, y: 0 })
    const lectures = [lectureOf(ONE), lectureOf({ ...ONE, name: 'L2' }, false)]
    expect(placedIn(store.all(), lectures).map((p) => p.bookmark.id)).toEqual([recent.id, old.id])
  })
})

describe('pageIn', () => {
  it('opens a remade, shorter PDF at its last page', () => {
    expect(pageIn({ page: 9, y: 0.5 }, 4)).toBe(4)
    expect(pageIn({ page: 2, y: 0.5 }, 4)).toBe(2)
  })
})
