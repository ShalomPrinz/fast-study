import { describe, it, expect, afterEach } from 'vitest'
import { i18n } from '@lingui/core'
import { messages as en } from '@/locales/en/messages.po'
import { messages as he } from '@/locales/he/messages.po'
import type { Item, Media, ResolvedMedia } from '@/features/downloads/services/autoDownloader'
import type { Section } from './sections'
import {
  OTHER_SECTION,
  SIDEBAR_SECTION,
  OTHER_LINKS_SECTION,
  courseRunId,
  groupSections,
  leafCount,
  parseSectionId,
  playlistRunId,
  runSectionKey,
  sectionId,
  sectionTitle,
  showsMediaSegment,
} from './sections'

function item(
  ref: string,
  section: string,
  media: Media = 'video',
  resolvedMedia?: ResolvedMedia,
): Item {
  return {
    ref,
    title: ref,
    kind: 'lecture',
    media,
    resolvedMedia,
    expandable: false,
    section,
    moodle: true,
  }
}

// A row the keyword hint says is not a lecture recording.
function stray(ref: string, section: string, media: Media = 'video'): Item {
  return { ...item(ref, section, media), likelyRecording: false }
}

const refs = (sections: Section[]) => sections.map((s) => [s.title, s.items.map((i) => i.ref)])

describe('groupSections', () => {
  it('keeps only the active media', () => {
    const items = [item('a', 'Week 1'), item('b', 'Week 1', 'material')]
    expect(refs(groupSections(items, 'video'))).toEqual([['Week 1', ['a']]])
    expect(refs(groupSections(items, 'material'))).toEqual([['Week 1', ['b']]])
  })

  it('isolates unknown rows into their own segment', () => {
    const items = [
      item('a', 'Week 1'),
      item('b', 'Week 1', 'material'),
      item('c', 'Week 1', 'unknown'),
    ]
    expect(refs(groupSections(items, 'unknown'))).toEqual([['Week 1', ['c']]])
    expect(refs(groupSections(items, 'video'))).toEqual([['Week 1', ['a']]])
    expect(refs(groupSections(items, 'material'))).toEqual([['Week 1', ['b']]])
  })

  it('keeps a resolved unknown row in the unknown segment', () => {
    const items = [
      item('a', 'Week 1', 'unknown', 'video'),
      item('b', 'Week 1', 'unknown', 'unsupported'),
    ]
    expect(refs(groupSections(items, 'unknown'))).toEqual([['Week 1', ['a', 'b']]])
    expect(groupSections(items, 'video')).toEqual([])
    expect(groupSections(items, 'material')).toEqual([])
  })

  it('drops a section with nothing on the active side', () => {
    const items = [item('a', 'Week 1'), item('b', 'Week 2', 'material')]
    expect(refs(groupSections(items, 'video'))).toEqual([['Week 1', ['a']]])
    expect(refs(groupSections(items, 'material'))).toEqual([['Week 2', ['b']]])
  })

  it('groups by section in first-seen order', () => {
    const items = [item('a', 'Week 2'), item('b', 'Week 1'), item('c', 'Week 2')]
    expect(refs(groupSections(items, 'video'))).toEqual([
      ['Week 2', ['a', 'c']],
      ['Week 1', ['b']],
    ])
  })

  it('files a blank heading under Other', () => {
    expect(refs(groupSections([item('a', '')], 'video'))).toEqual([['Other', ['a']]])
  })

  it('returns nothing when the active side is empty', () => {
    expect(groupSections([item('a', 'Week 1')], 'material')).toEqual([])
    expect(groupSections([], 'video')).toEqual([])
  })
})

describe('the Other links bucket', () => {
  it('pulls a non-recording row out of its heading, last', () => {
    const items = [stray('x', 'Week 1'), item('a', 'Week 1'), item('b', 'Week 2')]
    expect(refs(groupSections(items, 'video'))).toEqual([
      ['Week 1', ['a']],
      ['Week 2', ['b']],
      [OTHER_LINKS_SECTION, ['x']],
    ])
  })

  it('is absent when every row is a likely recording', () => {
    const sections = groupSections([item('a', 'Week 1')], 'video')
    expect(sections.every((s) => !s.synthetic)).toBe(true)
  })

  it('only marks the bucket synthetic', () => {
    const sections = groupSections([item('a', 'Week 1'), stray('x', 'Week 1')], 'video')
    expect(sections.map((s) => s.synthetic)).toEqual([false, true])
  })

  it('catches a stray unknown row too — that is where the new links land', () => {
    const items = [item('a', 'Week 1', 'unknown'), stray('y', 'Week 1', 'unknown')]
    expect(refs(groupSections(items, 'unknown'))).toEqual([
      ['Week 1', ['a']],
      [OTHER_LINKS_SECTION, ['y']],
    ])
  })

  it('has no run identity, so no bulk run can queue its rows', () => {
    const [bucket] = groupSections([stray('y', 'Week 1', 'unknown')], 'unknown')
    expect(bucket.synthetic).toBe(true)
  })

  it('keeps a real heading spelled the same as its own section', () => {
    const items = [item('a', OTHER_LINKS_SECTION), stray('x', 'Week 1')]
    const sections = groupSections(items, 'video')
    expect(refs(sections)).toEqual([
      [OTHER_LINKS_SECTION, ['a']],
      [OTHER_LINKS_SECTION, ['x']],
    ])
    expect(sections.map((s) => s.synthetic)).toEqual([false, true])
  })
})

describe('parseSectionId', () => {
  it('round-trips what sectionId builds', () => {
    expect(parseSectionId(sectionId('Algebra', 'video', 'Week 1'))).toEqual({
      course: 'Algebra',
      media: 'video',
      title: 'Week 1',
    })
  })

  it('keeps colons in the title', () => {
    expect(parseSectionId(sectionId('Algebra', 'material', 'Week 1: intro: part 2'))).toEqual({
      course: 'Algebra',
      media: 'material',
      title: 'Week 1: intro: part 2',
    })
  })

  it('handles every media', () => {
    for (const media of ['video', 'material', 'unknown'] as Media[])
      expect(parseSectionId(sectionId('C', media, 'S'))?.media).toBe(media)
  })

  it('rejects an unknown media segment', () => {
    expect(parseSectionId('Algebra:audio:Week 1')).toBeNull()
  })

  it('rejects ids missing a part', () => {
    expect(parseSectionId('Algebra:video')).toBeNull()
    expect(parseSectionId('Algebra')).toBeNull()
    expect(parseSectionId('')).toBeNull()
    expect(parseSectionId(':video:Week 1')).toBeNull()
    expect(parseSectionId('Algebra:video:')).toBeNull()
  })
})

describe('playlistRunId', () => {
  const section = sectionId('Algebra', 'video', 'Week 1')
  const ref = 'https://www.youtube.com/playlist?list=PL1:x'

  it('never equals a section key, even one whose title spells the ref', () => {
    expect(playlistRunId(section, ref)).not.toBe(sectionId('Algebra', 'video', `Week 1${ref}`))
    expect(playlistRunId(section, ref)).not.toBe(section)
  })

  it('maps back to its section key, and a section key to itself', () => {
    expect(runSectionKey(playlistRunId(section, ref))).toBe(section)
    expect(runSectionKey(section)).toBe(section)
  })
})

describe('sectionTitle', () => {
  afterEach(() => i18n.loadAndActivate({ locale: 'en', messages: en }))

  it('passes a real heading through untouched', () => {
    expect(sectionTitle('Week 1')).toBe('Week 1')
    i18n.loadAndActivate({ locale: 'he', messages: he })
    expect(sectionTitle('Week 1')).toBe('Week 1')
  })

  it('translates the Other sentinel', () => {
    i18n.loadAndActivate({ locale: 'he', messages: he })
    expect(sectionTitle(OTHER_SECTION)).toBe('אחר')
  })

  it('translates the Sidebar sentinel', () => {
    expect(sectionTitle(SIDEBAR_SECTION)).toBe('Sidebar')
    i18n.loadAndActivate({ locale: 'he', messages: he })
    expect(sectionTitle(SIDEBAR_SECTION)).toBe('סרגל צד')
    expect(parseSectionId(sectionId('Algebra', 'video', SIDEBAR_SECTION))?.title).toBe('Sidebar')
  })

  it('leaves the run key locale-independent', () => {
    const id = sectionId('Algebra', 'video', OTHER_SECTION)
    i18n.loadAndActivate({ locale: 'he', messages: he })
    expect(sectionId('Algebra', 'video', OTHER_SECTION)).toBe(id)
    expect(parseSectionId(id)?.title).toBe('Other')
  })
})

describe('leafCount', () => {
  const playlist: Item = { ...item('p', 'Week 1'), expandable: true }
  const rows = [item('a', 'Week 1'), playlist]

  it('counts an expanded playlist as its children — the leaves the run queues', () => {
    const children = { p: [item('p1', 'Week 1'), item('p2', 'Week 1')] }
    expect(leafCount(rows, (ref) => children[ref as 'p'] ?? null)).toBe(3)
  })

  it('counts a playlist as itself until its children are known', () => {
    expect(leafCount(rows, () => null)).toBe(2)
  })

  it('counts an expanded empty playlist as nothing', () => {
    expect(leafCount(rows, () => [])).toBe(1)
  })
})

describe('showsMediaSegment', () => {
  it('hides Unknown only while it is empty', () => {
    expect(showsMediaSegment('unknown', 0)).toBe(false)
    expect(showsMediaSegment('unknown', 2)).toBe(true)
  })

  it('always shows Videos and Materials', () => {
    expect(showsMediaSegment('video', 0)).toBe(true)
    expect(showsMediaSegment('material', 0)).toBe(true)
  })
})

describe('groupSections with the Sidebar sentinel', () => {
  it('keeps it a real, non-synthetic section of its own', () => {
    const items = [item('a', 'Week 1'), item('b', SIDEBAR_SECTION), item('c', '')]
    const sections = groupSections(items, 'video')
    expect(refs(sections)).toEqual([
      ['Week 1', ['a']],
      [SIDEBAR_SECTION, ['b']],
      [OTHER_SECTION, ['c']],
    ])
    expect(sections.every((s) => !s.synthetic)).toBe(true)
  })
})

describe('groupSections with assignment items', () => {
  it('groups assignment files by Moodle heading and sends a blank one to Other', () => {
    const items = [
      item('a', 'Week 1', 'assignment'),
      item('b', '', 'assignment'),
      item('c', 'Week 1', 'assignment'),
      item('d', 'Week 1'),
    ]
    expect(refs(groupSections(items, 'assignment'))).toEqual([
      ['Week 1', ['a', 'c']],
      [OTHER_SECTION, ['b']],
    ])
    expect(refs(groupSections(items, 'video'))).toEqual([['Week 1', ['d']]])
  })

  it('keys a run per course and media, and parses it back', () => {
    const id = sectionId('Algebra', 'assignment', 'Week 1')
    expect(parseSectionId(id)).toEqual({ course: 'Algebra', media: 'assignment', title: 'Week 1' })
  })

  it('shows the Assignments segment even while empty', () => {
    expect(showsMediaSegment('assignment', 0)).toBe(true)
  })
})

describe('courseRunId', () => {
  it('never equals a section key and parses as no section', () => {
    expect(courseRunId('Algebra')).toBe('Algebra:course')
    expect(parseSectionId(courseRunId('Algebra'))).toBeNull()
    expect(courseRunId('Algebra')).not.toBe(sectionId('Algebra', 'video', 'course'))
  })
})
