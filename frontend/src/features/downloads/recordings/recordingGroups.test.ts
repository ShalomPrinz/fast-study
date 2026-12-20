import { describe, it, expect } from 'vitest'
import type { Course } from '@/types'
import type { Item } from '@/services/autoDownloader'
import type { NewViewInput } from './recordingGroups'
import {
  buildNewView,
  courseSubmitGated,
  checkedRefs,
  entryCount,
  recognisedByRef,
  leftWithoutLanding,
  rowChecked,
  sectionCheck,
  selectableRefs,
  toggleSection,
} from './recordingGroups'

function item(ref: string, section: string, over: Partial<Item> = {}): Item {
  return {
    ref,
    title: ref,
    kind: 'lecture',
    media: 'video',
    expandable: false,
    section,
    likelyRecording: true,
    moodle: true,
    ...over,
  } as Item
}

const none = () => false
const base = {
  skipped: new Set<string>(),
  isDone: none,
  engaged: none,
  childrenOf: () => null,
  fetchedOf: () => null,
}

describe('buildNewView', () => {
  const items = [
    item('m1', 'W1', { media: 'material' }),
    item('v1', 'W2'),
    item('v2', 'W1'),
    item('a1', 'W1', { media: 'assignment' }),
    item('u1', 'W1', { media: 'unknown' }),
  ]

  it('orders media videos, materials, assignments, unknown and keeps Moodle order inside', () => {
    const groups = buildNewView(items, base)
    expect(groups.map((g) => g.media)).toEqual(['video', 'material', 'assignment', 'unknown'])
    expect(groups[0].sections.map((s) => s.title)).toEqual(['W2', 'W1'])
  })

  it('hides skipped and downloaded rows, and groups and sections left empty', () => {
    const groups = buildNewView(items, {
      ...base,
      skipped: new Set(['m1']),
      isDone: (i) => i.ref === 'v1',
    })
    expect(groups.map((g) => g.media)).toEqual(['video', 'assignment', 'unknown'])
    expect(groups[0].sections.map((s) => s.title)).toEqual(['W1'])
  })

  it('keeps a downloaded row that a run or download still holds', () => {
    const groups = buildNewView(items, {
      ...base,
      isDone: () => true,
      engaged: (r) => r === 'v1',
    })
    expect(selectableRefs(groups)).toEqual(['v1'])
  })

  it('lists a playlist as a header, then its unskipped, undone children in its section', () => {
    const playlist = item('p', 'W1', { expandable: true })
    const kids = [item('c1', 'W9'), item('c2', 'W9'), item('c3', 'W9')]
    const input = {
      ...base,
      skipped: new Set(['c2']),
      isDone: (i: Item) => i.ref === 'c3',
      childrenOf: (r: string) => (r === 'p' ? kids : null),
    }
    const [group] = buildNewView([playlist], input)
    expect(group.sections).toHaveLength(1)
    expect(group.sections[0].title).toBe('W1')
    expect(group.sections[0].entries.map((e) => [e.item.ref, e.playlist])).toEqual([
      ['p', true],
      ['c1', false],
    ])
    expect(selectableRefs([group])).toEqual(['c1'])
  })

  it('shows an unexpanded playlist with no selectable row, and drops a skipped one', () => {
    const playlist = item('p', 'W1', { expandable: true })
    const groups = buildNewView([playlist], base)
    expect(selectableRefs(groups)).toEqual([])
    expect(entryCount(groups[0].sections[0].entries)).toBe(1)
    expect(buildNewView([playlist], { ...base, skipped: new Set(['p']) })).toEqual([])
  })

  describe('playlist count', () => {
    const playlist = item('p', 'W1', { expandable: true })
    const kids = [item('c1', 'W1'), item('c2', 'W1'), item('c3', 'W1')]
    const count = (over: Partial<NewViewInput>) =>
      entryCount(buildNewView([playlist], { ...base, ...over })[0].sections[0].entries)

    it('is 1 while unfetched', () => expect(count({})).toBe(1))
    it('is 0 when collapsed with none listed', () => expect(count({ fetchedOf: () => [] })).toBe(0))
    it('counts only listed children when collapsed', () =>
      expect(count({ fetchedOf: () => kids, skipped: new Set(['c2']) })).toBe(2))
    it('counts listed children once when expanded', () => {
      const two = kids.slice(0, 2)
      expect(count({ fetchedOf: () => two, childrenOf: () => two })).toBe(2)
    })
  })
})

describe('selection', () => {
  const refs = ['a', 'b', 'c']
  const free = () => false

  it('starts with every row checked', () => {
    expect(checkedRefs(refs, new Set(), free)).toEqual(refs)
  })

  it('leaves out unchecked and engaged rows', () => {
    expect(checkedRefs(refs, new Set(['a']), (r) => r === 'c')).toEqual(['b'])
  })

  it('reads a section box as all, some or none of its free rows', () => {
    expect(sectionCheck(refs, new Set(), free)).toBe('all')
    expect(sectionCheck(refs, new Set(['a']), free)).toBe('some')
    expect(sectionCheck(refs, new Set(refs), free)).toBe('none')
    expect(sectionCheck(refs, new Set(['a']), (r) => r !== 'a')).toBe('none')
  })

  it('select-all unchecks a fully checked section and checks a partial one', () => {
    expect([...toggleSection(refs, new Set(), free)].sort()).toEqual(refs)
    expect([...toggleSection(refs, new Set(['a']), free)]).toEqual([])
  })

  it('reads all-engaged as checked, like its rows', () => {
    expect(sectionCheck(refs, new Set(), () => true)).toBe('all')
  })

  it('shows an engaged row checked even if it was unchecked', () => {
    expect(rowChecked('a', new Set(['a']), (r) => r === 'a')).toBe(true)
    expect(rowChecked('a', new Set(['a']), () => false)).toBe(false)
    expect(rowChecked('a', new Set(), () => false)).toBe(true)
  })

  it('unchecks submitted rows the run released without landing', () => {
    const out = leftWithoutLanding({
      submitted: new Set(['a', 'b', 'c', 'd']),
      inRun: new Set(['a', 'b', 'c']),
      engaged: (r) => r === 'a',
      landed: (r) => r === 'c',
    })
    // a still held, d not yet reported by the run, c landed (settled, not unchecked)
    expect(out.settled.sort()).toEqual(['b', 'c'])
    expect(out.unchecked).toEqual(['b'])
  })

  it('never touches an engaged row', () => {
    const next = toggleSection(refs, new Set(), (r) => r === 'c')
    expect([...next].sort()).toEqual(['a', 'b'])
  })
})

describe('recognisedByRef and the first-load banner', () => {
  const course = (over: Partial<Course>): Course[] => [
    {
      name: 'Algebra',
      source_url: null,
      lectures_only: false,
      lectures: [],
      recitations: [],
      assignments: [],
      skipped: [],
      ...over,
    },
  ]
  const lecture = (extra: object) =>
    ({ name: 'L1', materials: [], files: {}, ...extra }) as unknown as Course['lectures'][number]

  it('recognises each media by its own stored source', () => {
    const courses = course({
      lectures: [
        lecture({ videoSource: 'v' }),
        lecture({ audioSource: 'au' }),
        lecture({ materials: [{ source: 'm' }] }),
      ],
      assignments: [{ name: 'A', files: [{ source: 'a' }] }] as unknown as Course['assignments'],
    })
    expect(recognisedByRef({ ref: 'v', media: 'video' }, courses, 'Algebra')).toBe(true)
    expect(recognisedByRef({ ref: 'au', media: 'audio' }, courses, 'Algebra')).toBe(true)
    expect(
      recognisedByRef({ ref: 'au', media: 'unknown', resolvedMedia: 'audio' }, courses, 'Algebra'),
    ).toBe(true)
    expect(recognisedByRef({ ref: 'zz', media: 'audio' }, courses, 'Algebra')).toBe(false)
    expect(recognisedByRef({ ref: 'm', media: 'material' }, courses, 'Algebra')).toBe(true)
    expect(recognisedByRef({ ref: 'a', media: 'assignment' }, courses, 'Algebra')).toBe(true)
    expect(recognisedByRef({ ref: 'x', media: 'video' }, courses, 'Algebra')).toBe(false)
    expect(recognisedByRef({ ref: 'v', media: 'unknown' }, courses, 'Algebra')).toBe(false)
  })
})

describe('courseSubmitGated', () => {
  const base = { hasMoodleRow: true, locked: true, appending: false }
  it('holds a Moodle submit while another holder has the lock', () => {
    expect(courseSubmitGated(base)).toBe(true)
  })
  it('never holds a submit appended to this course run', () => {
    expect(courseSubmitGated({ ...base, appending: true })).toBe(false)
  })
  it('does not hold a submit with no Moodle row or a free lock', () => {
    expect(courseSubmitGated({ ...base, hasMoodleRow: false })).toBe(false)
    expect(courseSubmitGated({ ...base, locked: false })).toBe(false)
  })
})

describe('buildNewView audio', () => {
  it('lists the audio group after the video group and before materials', () => {
    const items = [
      item('m', 'S', { media: 'material' }),
      item('a', 'S', { media: 'audio' }),
      item('v', 'S'),
    ]
    expect(buildNewView(items, base).map((g) => g.media)).toEqual(['video', 'audio', 'material'])
  })

  it('drops an audio row already in the course from New', () => {
    const items = [item('a', 'S', { media: 'audio' })]
    expect(buildNewView(items, { ...base, isDone: () => true })).toEqual([])
  })
})
