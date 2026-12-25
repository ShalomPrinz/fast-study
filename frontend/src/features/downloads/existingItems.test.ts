import { describe, it, expect } from 'vitest'
import type { Course, FileInfo, FileStatus, Lecture, MaterialInfo } from '@/types'
import { NO_PROGRESS } from '@/test-progress'
import type { Media, ResolvedMedia } from '@/services/autoDownloader'
import {
  isAssignmentDone,
  existingNames,
  hasResource,
  holdsOtherSource,
  canonicalName,
  holdsSource,
  holderSuggestion,
  materialHeldAt,
  materialHolders,
  materialsOf,
  overwritesSource,
  sourceHolder,
  targetLanded,
} from './existingItems'

const EMPTY: FileInfo = { exists: false, size: null, mtime: null }
const PRESENT: FileInfo = { exists: true, size: 10, mtime: 1 }

// `name` or `name@source` — the tree omits `source` for a source-less material, never nulls it.
function material(spec: string): MaterialInfo {
  const [name, source] = spec.split('@')
  return source ? { name, size: 10, mtime: 1, source } : { name, size: 10, mtime: 1 }
}

function node(
  name: string,
  has: {
    materials?: string[]
    video?: boolean
    // A source no longer on disk, which the backend still reports.
    held?: boolean
    source?: string
    audio?: boolean
    audioSource?: string
  } = {},
): Lecture {
  const files = {
    'video.mp4': has.video ? PRESENT : EMPTY,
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
    materials: (has.materials ?? []).map(material),
    summaryMaterials: null,
    transcribePartial: null,
    removed: [],
    done: false,
    figuresPending: false,
    sourceAudio: has.audio ? { name: 'audio.mp3', ext: 'mp3', size: 10, mtime: 1 } : null,
    sourceIsAudio: !!has.audio,
    progress: { ...NO_PROGRESS, hasSource: !!(has.video || has.held || has.audio) },
    ...(has.source ? { videoSource: has.source } : {}),
    ...(has.audioSource ? { audioSource: has.audioSource } : {}),
  }
}

// `name@source,…` per assignment: [name, [file specs]].
function withAssignments(courses: Course[], specs: [string, string[]][]): Course[] {
  return courses.map((c) => ({
    ...c,
    assignments: specs.map(([name, files]) => ({
      name,
      done: false,
      lectures: [],
      docs: { intuition: null, solution: null },
      files: files.map((f) => {
        const [fname, source] = f.split('@')
        return source
          ? { name: fname, size: 1, mtime: 1, source, attach: true, text_mtime: null }
          : { name: fname, size: 1, mtime: 1, attach: true, text_mtime: null }
      }),
    })),
  }))
}

function tree(lectures: Lecture[], recitations: Lecture[] = []): Course[] {
  return [
    {
      name: 'Algebra',
      source_url: null,
      lectures_only: false,
      lectures,
      recitations,
      assignments: [],
      skipped: [],
    },
  ]
}

describe('existingNames', () => {
  it('lists the course nodes for the given kind — the material row datalist options', () => {
    const courses = tree([node('Lecture 1'), node('Lecture 2')], [node('Recitation 1')])
    expect(existingNames('lecture', courses, 'Algebra')).toEqual(['Lecture 1', 'Lecture 2'])
  })

  it('swaps to the recitations when the kind toggle flips', () => {
    const courses = tree([node('Lecture 1'), node('Lecture 2')], [node('Recitation 1')])
    expect(existingNames('recitation', courses, 'Algebra')).toEqual(['Recitation 1'])
  })

  it('is empty for an unknown course', () => {
    expect(existingNames('lecture', tree([node('Lecture 1')]), 'Calculus')).toEqual([])
  })
})

describe('materialsOf', () => {
  const courses = tree([
    node('Lecture 1'),
    node('Lecture 2', { materials: ['material.pdf', 'material.3.pdf'] }),
  ])

  it('lists the node materials in tree order', () => {
    expect(materialsOf('Lecture 2', 'lecture', courses, 'Algebra').map((m) => m.name)).toEqual([
      'material.pdf',
      'material.3.pdf',
    ])
  })

  it('is empty for a node with no materials and for one that does not exist', () => {
    expect(materialsOf('Lecture 1', 'lecture', courses, 'Algebra')).toEqual([])
    expect(materialsOf('Lecture 9', 'lecture', courses, 'Algebra')).toEqual([])
  })
})

describe('hasResource', () => {
  const courses = tree([
    node('Lecture 1', { video: true }),
    node('Lecture 2', { materials: ['material.pdf@refA'] }),
    node('Lecture 3'),
    node('Lecture 4', { materials: ['material.pdf@refA', 'material.2.pdf@refB'] }),
    node('Lecture 5', { materials: ['material.pdf'] }),
  ])
  const row = (media: Media, resolvedMedia?: ResolvedMedia, ref = 'refA') => ({
    ref,
    media,
    resolvedMedia,
  })

  it('is true for a material row only when the named node holds a material from its ref', () => {
    expect(hasResource(row('material'), 'Lecture 2', 'lecture', courses, 'Algebra')).toBe(true)
    expect(hasResource(row('material'), 'Lecture 4', 'lecture', courses, 'Algebra')).toBe(true)
    // Another lecture holds refA, but the typed one does not: the bulk run downloads it.
    expect(hasResource(row('material'), 'Lecture 3', 'lecture', courses, 'Algebra')).toBe(false)
    expect(hasResource(row('material'), 'Lecture 9', 'lecture', courses, 'Algebra')).toBe(false)
    expect(hasResource(row('material'), 'Lecture 2', 'recitation', courses, 'Algebra')).toBe(false)
    expect(
      hasResource(row('material', undefined, 'refZ'), 'Lecture 2', 'lecture', courses, 'Algebra'),
    ).toBe(false)
  })

  it('matches no row against a source-less material, nor a ref-less caller against any', () => {
    expect(
      hasResource(row('material', undefined, 'refZ'), 'Lecture 5', 'lecture', courses, 'Algebra'),
    ).toBe(false)
    expect(hasResource({ media: 'material' }, 'Lecture 5', 'lecture', courses, 'Algebra')).toBe(
      false,
    )
    expect(hasResource({ media: 'material' }, 'Lecture 2', 'lecture', courses, 'Algebra')).toBe(
      false,
    )
  })

  it('is true for a video row only when that node holds a video.mp4', () => {
    expect(hasResource(row('video'), 'Lecture 1', 'lecture', courses, 'Algebra')).toBe(true)
    expect(hasResource(row('video'), 'Lecture 2', 'lecture', courses, 'Algebra')).toBe(false)
  })

  it('is false for a node that does not exist', () => {
    expect(hasResource(row('video'), 'Lecture 9', 'lecture', courses, 'Algebra')).toBe(false)
    expect(
      hasResource(row('material', undefined, 'refZ'), 'Lecture 9', 'lecture', courses, 'Algebra'),
    ).toBe(false)
  })

  it('is false for a video row whose node exists but holds no video.mp4', () => {
    expect(hasResource(row('video'), 'Lecture 3', 'lecture', courses, 'Algebra')).toBe(false)
  })

  it('is false for an unprobed unknown row, whatever is on disk', () => {
    expect(hasResource(row('unknown'), 'Lecture 1', 'lecture', courses, 'Algebra')).toBe(false)
    expect(hasResource(row('unknown'), 'Lecture 4', 'lecture', courses, 'Algebra')).toBe(false)
  })

  it('follows the probed type once an unknown row is resolved', () => {
    expect(hasResource(row('unknown', 'video'), 'Lecture 1', 'lecture', courses, 'Algebra')).toBe(
      true,
    )
  })

  it('is false for a row probed as unsupported — nothing of it can land on disk', () => {
    expect(
      hasResource(row('unknown', 'unsupported'), 'Lecture 1', 'lecture', courses, 'Algebra'),
    ).toBe(false)
  })
})

describe('overwritesSource', () => {
  const courses = tree([
    node('Lecture 1', { video: true, materials: ['material.pdf'] }),
    node('Lecture 2', { materials: ['material.pdf'] }),
  ])
  const row = (media: Media, resolvedMedia?: ResolvedMedia) => ({ media, resolvedMedia })
  const overwrites = (r: ReturnType<typeof row>, name: string) =>
    overwritesSource(r, name, 'lecture', courses, 'Algebra')

  it('is true for an unprobed unknown row whose target holds video.mp4 — it may be a video', () => {
    expect(overwrites(row('unknown'), 'Lecture 1')).toBe(true)
  })

  it('is true for a video row, resolved or not, whose target holds video.mp4', () => {
    expect(overwrites(row('video'), 'Lecture 1')).toBe(true)
    expect(overwrites(row('unknown', 'video'), 'Lecture 1')).toBe(true)
  })

  it('is false when the target holds no video.mp4 or does not exist', () => {
    expect(overwrites(row('unknown'), 'Lecture 2')).toBe(false)
    expect(overwrites(row('unknown'), 'Lecture 9')).toBe(false)
  })

  it('is false for a material or unsupported row, which never replaces a video', () => {
    expect(overwrites(row('material'), 'Lecture 1')).toBe(false)
    expect(overwrites(row('unknown', 'unsupported'), 'Lecture 1')).toBe(false)
  })
})

describe('targetLanded', () => {
  const landed = (name: string, media: Media | 'unsupported', courses: Course[], ref = 'refA') =>
    targetLanded({ ref, name, kind: 'lecture', media }, courses, 'Algebra')

  it('reads a material target as landed only once a material from its own ref is there', () => {
    const courses = tree([
      node('Lecture 1', { materials: ['material.pdf@refA', 'material.2.pdf'] }),
    ])
    expect(landed('Lecture 1', 'material', courses, 'refA')).toBe(true)
    expect(landed('Lecture 1', 'material', courses, 'refB')).toBe(false)
  })

  it('checks only the named node for an audio target, never the split siblings', () => {
    const sibling = tree([node('Lecture 1.1', { audio: true })])
    expect(landed('Lecture 1', 'audio', sibling)).toBe(false)
    expect(landed('Lecture 1', 'audio', tree([node('Lecture 1', { audio: true })]))).toBe(true)
  })

  it('is true when the queued name itself holds the media', () => {
    expect(landed('Lecture 1', 'video', tree([node('Lecture 1', { video: true })]))).toBe(true)
  })

  it('is true when a split sibling holds the media instead of the queued name', () => {
    const courses = tree([node('Lecture 1.1', { video: true }), node('Lecture 1.2')])
    expect(landed('Lecture 1', 'video', courses)).toBe(true)
  })

  it('is false when the siblings exist but hold nothing — an earlier run left them bare', () => {
    const courses = tree([node('Lecture 1.1'), node('Lecture 1.2')])
    expect(landed('Lecture 1', 'video', courses)).toBe(false)
  })

  it('is false for an unprobed unknown target, even with the node on disk', () => {
    expect(landed('Lecture 1', 'unknown', tree([node('Lecture 1', { video: true })]))).toBe(false)
  })
})

describe('a removed video', () => {
  const courses = tree([
    node('On disk', { video: true }),
    node('Removed', { held: true }),
    node('Never had one'),
  ])

  it('counts a video on disk or a removed one, so bulk skips and a re-download confirms', () => {
    expect(hasResource({ media: 'video' }, 'On disk', 'lecture', courses, 'Algebra')).toBe(true)
    expect(hasResource({ media: 'video' }, 'Removed', 'lecture', courses, 'Algebra')).toBe(true)
    expect(overwritesSource({ media: 'video' }, 'Removed', 'lecture', courses, 'Algebra')).toBe(
      true,
    )
  })

  it('is false for a lecture with no video and for a missing one', () => {
    expect(hasResource({ media: 'video' }, 'Never had one', 'lecture', courses, 'Algebra')).toBe(
      false,
    )
    expect(hasResource({ media: 'video' }, 'Nowhere', 'lecture', courses, 'Algebra')).toBe(false)
  })
})

describe('holdsSource', () => {
  it('counts a source whose file was removed', () => {
    const courses = tree([node('L1', { held: true }), node('L2')])
    expect(holdsSource('L1', 'lecture', courses, courses[0].name)).toBe(true)
    expect(holdsSource('L2', 'lecture', courses, courses[0].name)).toBe(false)
  })

  it('matches the name trimmed and ignoring case, as the folder does', () => {
    const courses = tree([node('L1', { video: true })])
    expect(holdsSource(' l1 ', 'lecture', courses, courses[0].name)).toBe(true)
  })
})

describe('assignment rows', () => {
  const courses = withAssignments(tree([node('Lecture 1', { video: true })]), [
    ['תרגיל 1', ['a.pdf@refA', 'b.pdf']],
    ['תרגילון 1', ['c.pdf@refC']],
  ])
  const row = (ref: string, name: string) =>
    hasResource({ ref, media: 'assignment' }, name, 'lecture', courses, 'Algebra')

  it('is on disk only when a file of the named assignment came from this ref', () => {
    expect(row('refA', 'תרגיל 1')).toBe(true)
    expect(row('refA', 'תרגילון 1')).toBe(false)
    expect(row('refB', 'תרגיל 1')).toBe(false)
    expect(row('refA', 'Lecture 1')).toBe(false)
  })

  it('never matches a ref-less caller or a source-less file', () => {
    expect(hasResource({ media: 'assignment' }, 'תרגיל 1', 'lecture', courses, 'Algebra')).toBe(
      false,
    )
  })

  it('reads a target as landed by the same rule, never through split siblings', () => {
    const target = (name: string) =>
      targetLanded({ ref: 'refA', name, kind: 'lecture', media: 'assignment' }, courses, 'Algebra')
    expect(target('תרגיל 1')).toBe(true)
    expect(target('תרגיל')).toBe(false)
  })

  it('never counts as overwriting a stored video', () => {
    expect(
      overwritesSource({ media: 'assignment' }, 'Lecture 1', 'lecture', courses, 'Algebra'),
    ).toBe(false)
  })
})

describe('isAssignmentDone', () => {
  const base = withAssignments(tree([]), [
    ['A', []],
    ['B', []],
  ])
  const courses = base.map((c) => ({
    ...c,
    assignments: c.assignments.map((a) => ({ ...a, done: a.name === 'A' })),
  }))

  it('is true only for an existing assignment marked done', () => {
    expect(isAssignmentDone('A', courses, 'Algebra')).toBe(true)
    expect(isAssignmentDone('B', courses, 'Algebra')).toBe(false)
    expect(isAssignmentDone('New', courses, 'Algebra')).toBe(false)
    expect(isAssignmentDone('A', courses, 'Other')).toBe(false)
  })
})

describe('hasResource by video source', () => {
  const row = { ref: 'r1', media: 'video' as const }

  it('matches a video by the stored source under any lecture name and kind', () => {
    const courses = tree([node('Lecture 1', { video: true, source: 'r1' })])
    expect(hasResource(row, 'Another name', 'recitation', courses, 'Algebra')).toBe(true)
  })

  it('still counts a removed video, which keeps its source', () => {
    const courses = tree([node('Lecture 1', { held: true, source: 'r1' })])
    expect(hasResource(row, 'Other', 'lecture', courses, 'Algebra')).toBe(true)
  })

  it('falls back to the name only for a video with no recorded source', () => {
    const courses = tree([
      node('Lecture 2', { video: true }),
      node('Lecture 4', { video: true, source: 'other' }),
    ])
    expect(hasResource(row, 'Lecture 2', 'lecture', courses, 'Algebra')).toBe(true)
    expect(hasResource(row, 'Lecture 3', 'lecture', courses, 'Algebra')).toBe(false)
    expect(hasResource(row, 'Lecture 4', 'lecture', courses, 'Algebra')).toBe(false)
  })

  it('keeps the plain name rule for a ref-less caller', () => {
    const courses = tree([node('Lecture 4', { video: true, source: 'other' })])
    expect(hasResource({ media: 'video' }, 'Lecture 4', 'lecture', courses, 'Algebra')).toBe(true)
  })

  it('reads a split holding this ref as landed, and one from another ref as not', () => {
    const t = (name: string, source: string) =>
      targetLanded(
        { ref: 'r1', name, kind: 'lecture', media: 'video' },
        tree([node('Lecture 5.1', { video: true, source })]),
        'Algebra',
      )
    expect(t('Lecture 5', 'r1')).toBe(true)
    expect(t('Lecture 5', 'x')).toBe(false)
  })
})

describe('holdsOtherSource', () => {
  const courses = tree([
    node('Lecture 1', { video: true, source: 'other' }),
    node('Lecture 2', { video: true }),
    node('Lecture 3', { video: true, source: 'r1' }),
    node('Lecture 4'),
  ])
  const other = (name: string, row: Parameters<typeof holdsOtherSource>[0]) =>
    holdsOtherSource(row, name, 'lecture', courses, 'Algebra')

  it('is true only when the named lecture holds a video from another source', () => {
    const row = { ref: 'r1', media: 'video' as const }
    expect(other('Lecture 1', { ...row, ref: 'r9' })).toBe(true)
    expect(other('Lecture 2', row)).toBe(false)
    expect(other('Lecture 3', row)).toBe(false)
    expect(other('Lecture 4', row)).toBe(false)
  })

  it('is false when the row own ref is held under another name', () => {
    expect(other('Lecture 1', { ref: 'r1', media: 'video' })).toBe(false)
  })

  it('is false for a ref-less, unprobed or non-video row', () => {
    expect(other('Lecture 1', { media: 'video' })).toBe(false)
    expect(other('Lecture 1', { ref: 'r9', media: 'unknown' })).toBe(false)
    expect(other('Lecture 1', { ref: 'r9', media: 'material' })).toBe(false)
  })
})

describe('per-target material rule', () => {
  const courses = tree(
    [node('Lecture 1', { materials: ['material.pdf@refA'] }), node('Lecture 2')],
    [node('Recitation 1', { materials: ['material.pdf@refA', 'material.2.pdf'] })],
  )

  it('materialHeldAt is true only for the named node of the kind holding the ref', () => {
    expect(materialHeldAt('refA', 'Lecture 1', 'lecture', courses, 'Algebra')).toBe(true)
    expect(materialHeldAt('refA', 'Lecture 2', 'lecture', courses, 'Algebra')).toBe(false)
    expect(materialHeldAt('refA', 'Lecture 1', 'recitation', courses, 'Algebra')).toBe(false)
    expect(materialHeldAt('refB', 'Lecture 1', 'lecture', courses, 'Algebra')).toBe(false)
  })

  it('materialHolders lists lectures then recitations; hasResource and targetLanded follow the typed node', () => {
    expect(materialHolders('refA', courses, 'Algebra')).toEqual([
      { name: 'Lecture 1', kind: 'lecture' },
      { name: 'Recitation 1', kind: 'recitation' },
    ])
    expect(materialHolders('refZ', courses, 'Algebra')).toEqual([])
    const row = { ref: 'refA', media: 'material' as const }
    expect(hasResource(row, 'Lecture 2', 'lecture', courses, 'Algebra')).toBe(false)
    expect(hasResource(row, 'Lecture 1', 'lecture', courses, 'Algebra')).toBe(true)
    const target = (name: string) => ({
      ref: 'refA',
      name,
      kind: 'lecture' as const,
      media: 'material' as const,
    })
    expect(targetLanded(target('Lecture 2'), courses, 'Algebra')).toBe(false)
    expect(targetLanded(target('Lecture 1'), courses, 'Algebra')).toBe(true)
  })

  it('holderSuggestion keeps a guess that holds the ref, else the first holder of the kind', () => {
    expect(holderSuggestion('refA', 'Lecture 1', 'lecture', courses, 'Algebra')).toBe('Lecture 1')
    expect(holderSuggestion('refA', 'Lecture 2', 'lecture', courses, 'Algebra')).toBe('Lecture 1')
    expect(holderSuggestion('refA', 'Lecture 2', 'recitation', courses, 'Algebra')).toBe(
      'Recitation 1',
    )
    expect(holderSuggestion('refA', 'Lecture 2', undefined, courses, 'Algebra')).toBe('Lecture 1')
    expect(holderSuggestion('refZ', 'Lecture 2', 'lecture', courses, 'Algebra')).toBe('Lecture 2')
  })
})

describe('sourceHolder', () => {
  it('names the node holding the ref, lectures before recitations, whatever it is called', () => {
    const courses = tree(
      [node('Lecture 1'), node('Intro', { video: true, source: 'r1' })],
      [node('Recitation 1', { video: true, source: 'r1' }), node('Recitation 2', { source: 'r2' })],
    )
    expect(sourceHolder('r1', courses, 'Algebra')).toEqual({ name: 'Intro', kind: 'lecture' })
    expect(sourceHolder('r2', courses, 'Algebra')).toEqual({
      name: 'Recitation 2',
      kind: 'recitation',
    })
    expect(sourceHolder('r3', courses, 'Algebra')).toBeUndefined()
    expect(sourceHolder('r1', courses, 'Calculus')).toBeUndefined()
  })
})

describe('audio rows', () => {
  const row = { ref: 'a1', media: 'audio' as const }
  const held = tree([node('Lecture 1', { audio: true, audioSource: 'a1' })])

  it('is held by the audio source under any name and kind, and when removed', () => {
    expect(hasResource(row, 'Other', 'recitation', held, 'Algebra')).toBe(true)
    expect(hasResource({ ...row, ref: 'x' }, 'Other', 'lecture', held, 'Algebra')).toBe(false)
    expect(sourceHolder('a1', held, 'Algebra')).toEqual({ name: 'Lecture 1', kind: 'lecture' })
  })

  it('counts a lecture holding audio as a source like one holding video', () => {
    const courses = tree([node('Lecture 2', { audio: true }), node('Lecture 3', { video: true })])
    expect(hasResource(row, 'Lecture 2', 'lecture', courses, 'Algebra')).toBe(true)
    expect(hasResource(row, 'Lecture 3', 'lecture', courses, 'Algebra')).toBe(true)
    expect(hasResource({ media: 'audio' }, 'Lecture 2', 'lecture', courses, 'Algebra')).toBe(true)
    expect(hasResource(row, 'Lecture 4', 'lecture', courses, 'Algebra')).toBe(false)
  })

  it('does not call a lecture with another recorded source the same row', () => {
    const courses = tree([node('Lecture 1', { audio: true, audioSource: 'other' })])
    expect(hasResource(row, 'Lecture 1', 'lecture', courses, 'Algebra')).toBe(false)
  })

  it('treats a video row over a held audio the same way', () => {
    const courses = tree([node('Lecture 1', { audio: true, audioSource: 'a1' })])
    const video = { ref: 'v1', media: 'video' as const }
    expect(hasResource(video, 'Lecture 1', 'lecture', courses, 'Algebra')).toBe(false)
    expect(holdsOtherSource(video, 'Lecture 1', 'lecture', courses, 'Algebra')).toBe(true)
  })

  it('asks the replace confirmation over any held source and the other-source warning for a new ref', () => {
    const audioHeld = tree([
      node('A', { audio: true, audioSource: 'a1' }),
      node('V', { video: true }),
    ])
    expect(overwritesSource(row, 'A', 'lecture', audioHeld, 'Algebra')).toBe(true)
    expect(overwritesSource(row, 'V', 'lecture', audioHeld, 'Algebra')).toBe(true)
    expect(overwritesSource(row, 'New', 'lecture', audioHeld, 'Algebra')).toBe(false)
    expect(holdsOtherSource({ ...row, ref: 'a9' }, 'A', 'lecture', audioHeld, 'Algebra')).toBe(true)
    expect(holdsOtherSource(row, 'A', 'lecture', audioHeld, 'Algebra')).toBe(false)
  })

  it('reads a landed audio target from the tree', () => {
    const t = { ref: 'a1', name: 'Lecture 1', kind: 'lecture' as const, media: 'audio' as const }
    expect(targetLanded(t, held, 'Algebra')).toBe(true)
    expect(targetLanded(t, tree([node('Lecture 1')]), 'Algebra')).toBe(false)
  })
})

describe('canonicalName', () => {
  it('matches and sends the spelling the database stores, so a typed illegal character hides nothing', () => {
    const courses = tree([node('R1')])
    expect(canonicalName('r1?', 'lecture', courses, courses[0].name)).toBe('R1')
    expect(canonicalName('New: 2.', 'lecture', courses, courses[0].name)).toBe('New 2')
  })

  it('keeps a name with no legal character as typed, for the server to refuse', () => {
    const courses = tree([node('R1')])
    expect(canonicalName(' ?? ', 'lecture', courses, courses[0].name)).toBe('??')
  })

  it('keeps a name holding a path separator as typed, for the server to refuse', () => {
    const courses = tree([node('Ex 12')])
    expect(canonicalName(' Ex 1/2 ', 'lecture', courses, courses[0].name)).toBe('Ex 1/2')
    expect(canonicalName('a\\b?', 'lecture', courses, courses[0].name)).toBe('a\\b?')
  })

  it('returns the existing node spelling for a case-different name, else the trimmed name', () => {
    const courses = tree([node('R1', { video: true })])
    expect(canonicalName(' r1 ', 'lecture', courses, courses[0].name)).toBe('R1')
    expect(canonicalName(' New ', 'lecture', courses, courses[0].name)).toBe('New')
  })
  it('prefers the exact spelling over a case-insensitive one', () => {
    const courses = tree([node('R1'), node('r1')])
    expect(canonicalName('r1', 'lecture', courses, courses[0].name)).toBe('r1')
    expect(canonicalName('R1', 'lecture', courses, courses[0].name)).toBe('R1')
  })
})
