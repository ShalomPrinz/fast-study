import { describe, it, expect } from 'vitest'
import type { Item, Media } from '@/services/autoDownloader'
import type { NewGroup } from './recordingGroups'
import {
  chipMedias,
  filterNewGroups,
  mediaCounts,
  queueBreakdown,
  shownMedias,
  titleMatches,
  toggleMedia,
} from './recordingFilter'

function item(ref: string, title: string, media: Media = 'video', expandable = false): Item {
  return { ref, title, media, expandable } as Item
}
const entry = (i: Item, playlist = false, count = 1) => ({ item: i, playlist, count })
const group = (media: Media, ...entries: ReturnType<typeof entry>[]): NewGroup => ({
  media,
  sections: [{ title: 'S', synthetic: false, entries }],
})

describe('mediaCounts', () => {
  const items = [item('a', 'A'), item('b', 'B'), item('c', 'C', 'material')]
  const groups = [group('video', entry(items[0]))]
  it('counts every item per media in All', () => {
    expect(mediaCounts('all', items, groups)).toEqual({
      video: 2,
      audio: 0,
      material: 1,
      assignment: 0,
      unknown: 0,
    })
  })
  it('counts the rows to approve in New', () => {
    expect(mediaCounts('new', items, groups).video).toBe(1)
    expect(mediaCounts('new', items, groups).material).toBe(0)
  })
})

describe('chips', () => {
  const counts = { video: 4, audio: 1, material: 0, assignment: 2, unknown: 0 }
  it('hides empty media', () => {
    expect(chipMedias(counts)).toEqual(['video', 'audio', 'assignment'])
  })
  it('lists only chosen non-empty media', () => {
    expect(shownMedias(new Set<Media>(['assignment', 'material']), counts)).toEqual(['assignment'])
    expect(shownMedias(new Set<Media>(['audio', 'video']), counts)).toEqual(['video', 'audio'])
  })
  it('toggles a media in and out', () => {
    const on = new Set<Media>(['video'])
    expect([...toggleMedia(on, 'video')]).toEqual([])
    expect([...toggleMedia(on, 'material')]).toEqual(['video', 'material'])
  })
})

describe('titleMatches', () => {
  it('is a case-insensitive contains', () => {
    expect(titleMatches('Lecture 3 – שיעור', 'LECT')).toBe(true)
    expect(titleMatches('Lecture 3', 'quiz')).toBe(false)
  })
  it('matches everything for a blank query', () => {
    expect(titleMatches('x', '   ')).toBe(true)
  })
})

describe('filterNewGroups', () => {
  const all = new Set<Media>(['video', 'material'])
  const groups = [
    group('video', entry(item('1', 'Intro')), entry(item('2', 'Graphs'))),
    group('material', entry(item('3', 'Slides'))),
  ]
  it('drops unchosen media', () => {
    expect(filterNewGroups(groups, new Set<Media>(['material']), '').map((g) => g.media)).toEqual([
      'material',
    ])
  })
  it('drops sections and media the name leaves empty', () => {
    const out = filterNewGroups(groups, all, 'graph')
    expect(out.map((g) => g.media)).toEqual(['video'])
    expect(out[0].sections[0].entries.map((e) => e.item.ref)).toEqual(['2'])
    expect(filterNewGroups(groups, all, 'zzz')).toEqual([])
  })
  it('keeps a playlist header for a matching child, and all children for a matching header', () => {
    const list = item('p', 'Playlist', 'video', true)
    const g = [
      group('video', entry(list, true), entry(item('c1', 'Alpha')), entry(item('c2', 'Beta'))),
    ]
    const byChild = filterNewGroups(g, all, 'beta')[0].sections[0].entries
    expect(byChild.map((e) => e.item.ref)).toEqual(['p', 'c2'])
    const byHead = filterNewGroups(g, all, 'playl')[0].sections[0].entries
    expect(byHead.map((e) => e.item.ref)).toEqual(['p', 'c1', 'c2'])
  })
})

describe('queueBreakdown', () => {
  it('counts per media in display order and omits zero parts', () => {
    const q = [
      { media: 'material' },
      { media: 'audio' },
      { media: 'video' },
      { media: 'material' },
    ] as Item[]
    expect(queueBreakdown(q)).toEqual([
      ['video', 1],
      ['audio', 1],
      ['material', 2],
    ])
  })
})
