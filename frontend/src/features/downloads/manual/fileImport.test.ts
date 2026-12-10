import { describe, it, expect } from 'vitest'
import {
  canCancelImport,
  seenAtMount,
  actionRoute,
  addToSelection,
  modeFor,
  offersMoveVideo,
  pickableExtensions,
  formatBytes,
  importBlocker,
  importsInto,
  importAnnouncement,
  importRoute,
  isMp4,
  pathOf,
  percentOf,
} from './fileImport'

const file = (name: string, type = '') => ({ name, type }) as File

describe('the .mp4 and material pick rules', () => {
  it('takes a name or a type that says mp4, case-insensitively', () => {
    expect(isMp4(file('Lecture.MP4'))).toBe(true)
    expect(isMp4(file('blob', 'video/mp4'))).toBe(true)
    expect(isMp4(file('a.mkv', 'video/x-matroska'))).toBe(false)
  })

  it('takes one .mp4 and any allowed material, and says what it refused', () => {
    const allowed = new Set(['pdf', 'docx'])
    const video = file('a.mp4')
    const pdf = file('n.pdf')
    expect(addToSelection([], [video, pdf], allowed)).toEqual({
      files: [video, pdf],
      unsupported: [],
      extraVideo: false,
    })
    const second = file('b.mp4')
    const exe = file('x.exe')
    expect(addToSelection([video], [second, exe, file('no-ext')], allowed)).toEqual({
      files: [video],
      unsupported: ['x.exe', 'no-ext'],
      extraVideo: true,
    })
  })

  it('skips a file already chosen and lets any type through while the allowed set is unknown', () => {
    const pdf = { ...file('n.pdf'), size: 1, lastModified: 2 } as File
    expect(addToSelection([pdf], [pdf], null).files).toEqual([pdf])
    expect(addToSelection([], [file('x.exe')], null).unsupported).toEqual([])
  })

  it('knows the allowed set only once it is really read', () => {
    expect(pickableExtensions(null)).toBeNull()
    expect(pickableExtensions(new Set(['pdf', 'png']))).toEqual(new Set(['pdf', 'png']))
  })
})

describe('the three import actions', () => {
  const video = file('a.mp4')
  const pdf = file('n.pdf')

  it('moves only the video under Move video, and everything under Move', () => {
    expect(modeFor('copy', video)).toBe('copy')
    expect(modeFor('move', pdf)).toBe('move')
    expect(modeFor('move-video', video)).toBe('move')
    expect(modeFor('move-video', pdf)).toBe('copy')
  })

  it('offers Move video only for a video beside something else', () => {
    expect(offersMoveVideo([video])).toBe(false)
    expect(offersMoveVideo([pdf])).toBe(false)
    expect(offersMoveVideo([video, pdf])).toBe(true)
  })

  it('refuses a move with no path, but uploads a copy', () => {
    const none = () => ''
    const some = () => '/x'
    expect(actionRoute('copy', [video, pdf], none)).toBe('upload')
    expect(actionRoute('move-video', [video, pdf], none)).toBe('unavailable')
    expect(actionRoute('move-video', [pdf], none)).toBe('upload')
    expect(actionRoute('move', [video, pdf], some)).toBe('path')
  })
})

describe('the import route', () => {
  it('uses the path when there is one, uploads a plain-browser Copy, and refuses a plain-browser Move', () => {
    expect(importRoute('copy', 'C:\\a.mp4')).toBe('path')
    expect(importRoute('move', 'C:\\a.mp4')).toBe('path')
    expect(importRoute('copy', '')).toBe('upload')
    expect(importRoute('move', '')).toBe('unavailable')
  })

  it('reads the path off the bridge, empty when the bridge or the function is absent', () => {
    const f = file('a.mp4')
    expect(pathOf(f, undefined)).toBe('')
    expect(pathOf(f, {})).toBe('')
    expect(pathOf(f, { pathForFile: () => '/x/a.mp4' })).toBe('/x/a.mp4')
  })
})

describe('importBlocker', () => {
  const ready = {
    hasFiles: true,
    course: 'Algo',
    name: 'L1',
    busy: false,
    importing: false,
    route: 'path' as const,
  }
  it('names the first unmet requirement in order', () => {
    expect(importBlocker({ ...ready, hasFiles: false, course: '', name: '', busy: true })).toBe(
      'no-files',
    )
    expect(importBlocker({ ...ready, course: '', name: '', busy: true })).toBe('no-course')
    expect(importBlocker({ ...ready, name: ' ', busy: true })).toBe('no-name')
    expect(importBlocker({ ...ready, busy: true, route: 'unavailable' })).toBe('busy')
    expect(importBlocker({ ...ready, importing: true, route: 'unavailable' })).toBe('importing')
    expect(importBlocker({ ...ready, route: 'unavailable' })).toBe('desktop-only')
    expect(importBlocker(ready)).toBeNull()
  })
})

describe('sizes and percent', () => {
  it('formats bytes and clamps the percent', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(1536)).toBe('1.5 KB')
    expect(formatBytes(540 * 1024 * 1024)).toBe('540 MB')
    expect(formatBytes(1.2 * 1024 ** 3)).toBe('1.2 GB')
    expect(percentOf(540, 1200)).toBe(45)
    expect(percentOf(5, 0)).toBe(0)
    expect(percentOf(9, 3)).toBe(100)
  })
})

describe('importAnnouncement', () => {
  it('speaks the start, the end and a failure, and nothing else', () => {
    expect(importAnnouncement(undefined, 'running')).toBe('start')
    expect(importAnnouncement('running', 'running')).toBeNull()
    expect(importAnnouncement('running', 'done')).toBe('done')
    expect(importAnnouncement('running', 'error')).toBe('error')
    expect(importAnnouncement('running', 'cancelled')).toBeNull()
    expect(importAnnouncement('error', 'running')).toBe('start')
  })
})

describe('canCancelImport', () => {
  it('offers Cancel until every byte is copied or sent', () => {
    expect(canCancelImport(0, 0)).toBe(true)
    expect(canCancelImport(3, 4)).toBe(true)
    expect(canCancelImport(4, 4)).toBe(false)
  })
})

describe('seenAtMount', () => {
  it('seeds every present entry so a remount announces nothing until one changes', () => {
    const seen = seenAtMount([
      { key: 1, status: 'done' },
      { key: 2, status: 'running' },
    ])
    expect(importAnnouncement(seen.get(1), 'done')).toBeNull()
    expect(importAnnouncement(seen.get(2), 'running')).toBeNull()
    expect(importAnnouncement(seen.get(2), 'done')).toBe('done')
    expect(importAnnouncement(seen.get(3), 'running')).toBe('start')
  })
})

describe('importsInto', () => {
  const e = (status: 'running' | 'done', over = {}) => ({
    course: 'Algo',
    lecture: 'L1',
    kind: 'lecture',
    file: { name: 'v.mp4', type: 'video/mp4' },
    status,
    doneAt: status === 'done' ? 100 : null,
    ...over,
  })
  it('matches the status, course and kind, casefolded and trimmed', () => {
    const target = { course: ' algo ', lecture: 'l1 ', kind: 'lecture' }
    expect(importsInto([e('running')], target, 'running')).toBe(true)
    expect(importsInto([e('done')], target, 'running')).toBe(false)
    expect(importsInto([e('done')], target, 'done')).toBe(true)
    expect(importsInto([e('running', { kind: 'recitation' })], target, 'running')).toBe(false)
    expect(importsInto([e('running', { course: 'Other' })], target, 'running')).toBe(false)
    expect(importsInto([e('running', { lecture: 'L2' })], target, 'running')).toBe(false)
  })
  it('counts a done import only until the tree refreshes after it finished', () => {
    const target = { course: 'Algo', lecture: 'L1', kind: 'lecture' }
    expect(importsInto([e('done')], target, 'done', 50)).toBe(true)
    expect(importsInto([e('done')], target, 'done', 100)).toBe(false)
    expect(importsInto([e('done')], target, 'done', 200)).toBe(false)
  })
  it('ignores a finished material import', () => {
    const target = { course: 'Algo', lecture: 'L1', kind: 'lecture' }
    const material = e('done', { file: { name: 'n.pdf', type: 'application/pdf' } })
    expect(importsInto([material], target, 'done')).toBe(false)
  })
})
