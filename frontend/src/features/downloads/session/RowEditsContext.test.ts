// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import type { Course, FileInfo, FileStatus, Lecture } from '@/types'
import { NO_PROGRESS } from '@/test-progress'
import type { Item, Media } from '@/services/autoDownloader'
import { resolveRow, useRowLocks } from './RowEditsContext'

const EMPTY: FileInfo = { exists: false, size: null, mtime: null }

function node(name: string): Lecture {
  const files = {
    'video.mp4': EMPTY,
    'audio.mp3': EMPTY,
    'transcript.txt': EMPTY,
    'transcript.partial.txt': EMPTY,
    'summary.md': EMPTY,
    'summary.pdf': EMPTY,
    'drive_url.txt': EMPTY,
  } satisfies FileStatus
  return {
    name,
    files,
    materials: [],
    summaryMaterials: null,
    transcribePartial: null,
    removed: [],
    done: false,
    figuresPending: false,
    sourceAudio: null,
    sourceIsAudio: false,
    progress: NO_PROGRESS,
  }
}

const COURSES: Course[] = [
  {
    name: 'Algebra',
    source_url: null,
    lectures_only: false,
    lectures: [node('Lecture 1'), node('Lecture 2')],
    recitations: [node('Recitation 4')],
    assignments: [],
    skipped: [],
  },
]

function item(media: Media, title = 'slides'): Item {
  return { ref: 'r1', title, kind: 'lecture', media, expandable: false, section: '', moodle: true }
}

describe('resolveRow material holder preference', () => {
  const held = structuredClone(COURSES)
  held[0].lectures[0].materials = [{ name: 'material.pdf', size: 1, mtime: 1, source: 'r1' }]

  it('points an unedited name at the lecture already holding the ref', () => {
    const row = resolveRow(item('material', 'שקפי הרצאה 2'), undefined, held, 'Algebra')
    expect(row.name).toBe('Lecture 1')
  })

  it('applies to an unknown row a probe resolved to material', () => {
    const probed = { ...item('unknown', 'שקפי הרצאה 2'), resolvedMedia: 'material' } as Item
    expect(resolveRow(probed, undefined, held, 'Algebra').name).toBe('Lecture 1')
  })

  it('lets a typed name win and leaves other media alone', () => {
    const typed = resolveRow(item('material'), { name: 'Lecture 2' }, held, 'Algebra')
    expect(typed.name).toBe('Lecture 2')
    expect(resolveRow(item('video', 'הרצאה 2'), undefined, held, 'Algebra').name).toBe('Lecture 2')
  })

  it('lets a lock win', () => {
    const lock = { course: 'Algebra', name: 'Lecture 2', kind: 'lecture' as const }
    expect(resolveRow(item('material'), undefined, held, 'Algebra', lock).name).toBe('Lecture 2')
  })
})

describe('resolveRow', () => {
  it('defaults a material row to the lecture its title names', () => {
    const row = resolveRow(item('material', 'שקפי הרצאה 5'), undefined, COURSES, 'Algebra')
    expect(row).toEqual({
      kind: 'lecture',
      suggestion: 'Lecture 5',
      value: 'Lecture 5',
      name: 'Lecture 5',
    })
  })

  it('defaults a material row with a numberless title to the next new lecture', () => {
    const row = resolveRow(item('material'), undefined, COURSES, 'Algebra')
    expect(row.name).toBe('Lecture 3')
  })

  it('still defaults a video row to the next new lecture', () => {
    const row = resolveRow(item('video', 'הרצאה 8'), undefined, COURSES, 'Algebra')
    expect(row.name).toBe('Lecture 8')
  })

  it('names an unknown-media row from its title like any other', () => {
    const row = resolveRow(item('unknown', 'הרצאה 8'), undefined, COURSES, 'Algebra')
    expect(row.name).toBe('Lecture 8')
  })

  it('re-derives a material row against the recitations when the kind toggle flips', () => {
    const row = resolveRow(
      item('material', 'תרגול 3 - פתרונות'),
      { kind: 'recitation' },
      COURSES,
      'Algebra',
    )
    expect(row).toMatchObject({ kind: 'recitation', name: 'Recitation 3' })
  })

  it('accepts a free-text lecture that does not exist yet, pinned against the kind toggle', () => {
    const edit = { name: 'Lecture 12' }
    expect(resolveRow(item('material'), edit, COURSES, 'Algebra').name).toBe('Lecture 12')
    expect(
      resolveRow(item('material'), { ...edit, kind: 'recitation' }, COURSES, 'Algebra').name,
    ).toBe('Lecture 12')
  })

  it('falls back to the suggestion when the field is cleared', () => {
    const row = resolveRow(item('material', 'שקפי הרצאה 5'), { name: '  ' }, COURSES, 'Algebra')
    expect({ value: row.value, name: row.name }).toEqual({ value: '  ', name: 'Lecture 5' })
  })
})

describe('resolveRow with a path separator in the typed name', () => {
  it('sends an assignment name as typed, so it never merges into another', () => {
    const row = resolveRow(item('assignment'), { name: 'Ex 1/2' }, COURSES, 'Algebra')
    expect(row.name).toBe('Ex 1/2')
  })
})

describe('a download lock', () => {
  const EMPTY_COURSE: Course[] = [
    {
      name: 'Algebra',
      source_url: null,
      lectures_only: false,
      lectures: [],
      recitations: [],
      assignments: [],
      skipped: [],
    },
  ]
  // The SSE refresh after the first download lands.
  const LANDED: Course[] = [{ ...EMPTY_COURSE[0], lectures: [node('Lecture 1')] }]
  const untitled = (ref: string): Item => ({ ...item('video'), ref })

  it('keeps a downloaded untitled row on its name once that lecture lands, while a sibling moves on', () => {
    const { result } = renderHook(() => useRowLocks())
    const first = untitled('r1')
    const { name, kind } = resolveRow(first, undefined, EMPTY_COURSE, 'Algebra')
    expect(name).toBe('Lecture 1')
    act(() => result.current.lock('r1', { course: 'Algebra', name, kind }))

    const locks = result.current.locks
    expect(resolveRow(first, undefined, LANDED, 'Algebra', locks.r1).name).toBe('Lecture 1')
    expect(resolveRow(untitled('r2'), undefined, LANDED, 'Algebra', locks.r2).name).toBe(
      'Lecture 2',
    )
  })

  it('is dropped on unmount, so the row follows the suggestion again', () => {
    const first = renderHook(() => useRowLocks())
    act(() =>
      first.result.current.lock('r1', { course: 'Algebra', name: 'Lecture 1', kind: 'lecture' }),
    )
    first.unmount()

    const { result } = renderHook(() => useRowLocks())
    expect(
      resolveRow(untitled('r1'), undefined, LANDED, 'Algebra', result.current.locks.r1).name,
    ).toBe('Lecture 2')
  })

  it('yields to a typed or server-renamed name', () => {
    const lock = { course: 'Algebra', name: 'Lecture 1', kind: 'lecture' as const }
    const row = resolveRow(untitled('r1'), { name: 'Lecture 1_' }, LANDED, 'Algebra', lock)
    expect(row.name).toBe('Lecture 1_')
  })

  it('stops applying when the kind toggle or the course moves off it', () => {
    const lock = { course: 'Algebra', name: 'Lecture 1', kind: 'lecture' as const }
    const flipped = resolveRow(untitled('r1'), { kind: 'recitation' }, LANDED, 'Algebra', lock)
    expect(flipped.name).toBe('Recitation 1')
    const elsewhere = { ...lock, course: 'Calculus' }
    expect(resolveRow(untitled('r1'), undefined, LANDED, 'Algebra', elsewhere).name).toBe(
      'Lecture 2',
    )
  })
})

describe('resolveRow in a lectures-only course', () => {
  const ONLY: Course[] = [{ ...COURSES[0], lectures_only: true }]
  const recitation = (title: string): Item => ({ ...item('video', title), kind: 'recitation' })

  it("saves a new recitation-guessed row as a lecture, keeping the guess's prefix", () => {
    const row = resolveRow(recitation('תרגול 5'), undefined, ONLY, 'Algebra')
    expect(row).toMatchObject({ kind: 'lecture', name: 'Recitation 5' })
  })

  it('ignores a kind toggled before the switch', () => {
    const row = resolveRow(item('video', 'הרצאה 3'), { kind: 'recitation' }, ONLY, 'Algebra')
    expect(row).toMatchObject({ kind: 'lecture', name: 'Lecture 3' })
  })

  it("keeps an existing recitation's own kind, so its download still reads as on disk", () => {
    const row = resolveRow(recitation('תרגול 4'), undefined, ONLY, 'Algebra')
    expect(row).toMatchObject({ kind: 'recitation', name: 'Recitation 4' })
  })

  it('numbers a numberless row past lectures and recitations together', () => {
    const row = resolveRow(recitation('intro'), undefined, ONLY, 'Algebra')
    expect(row).toMatchObject({ kind: 'lecture', name: 'Lecture 5' })
  })
})

describe('resolveRow sends the existing spelling', () => {
  it('maps a differently-cased typed name onto the existing node', () => {
    const row = resolveRow(
      item('video'),
      { name: ' recitation 4 ', kind: 'recitation' },
      COURSES,
      'Algebra',
    )
    expect(row.name).toBe('Recitation 4')
  })

  it('maps it in a lectures-only course too, and sends a new name as typed', () => {
    const only: Course[] = [{ ...COURSES[0], lectures_only: true }]
    expect(resolveRow(item('video'), { name: 'RECITATION 4' }, only, 'Algebra')).toMatchObject({
      kind: 'recitation',
      name: 'Recitation 4',
    })
    expect(resolveRow(item('video'), { name: ' New one ' }, COURSES, 'Algebra').name).toBe(
      'New one',
    )
  })
})

describe('resolveRow for an assignment row', () => {
  const file = (assignment: string): Item => ({
    ...item('assignment', `${assignment} — a.pdf`),
    assignment,
    filename: 'a.pdf',
  })

  it('files into the stored spelling of a title with illegal characters, showing it as typed', () => {
    const resolved = resolveRow(file('Ex: 1?'), undefined, COURSES, 'Algebra')
    expect(resolved.name).toBe('Ex 1')
    expect(resolved.value).toBe('Ex: 1?')
  })

  it('suggests the Moodle assignment title verbatim, so numbered titles never merge', () => {
    expect(resolveRow(file('תרגיל 1'), undefined, COURSES, 'Algebra').suggestion).toBe('תרגיל 1')
    expect(resolveRow(file('תרגילון 1'), undefined, COURSES, 'Algebra').suggestion).toBe(
      'תרגילון 1',
    )
  })

  it('follows an edit, falls back to the suggestion when blank, and ignores the kind toggle', () => {
    const typed = resolveRow(file('HW'), { name: 'Set 2', kind: 'recitation' }, COURSES, 'Algebra')
    expect(typed).toMatchObject({ name: 'Set 2', kind: 'lecture' })
    expect(resolveRow(file('HW'), { name: '  ' }, COURSES, 'Algebra').name).toBe('HW')
  })
})
