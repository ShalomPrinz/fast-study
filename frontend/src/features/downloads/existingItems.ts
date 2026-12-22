import type { AssignmentFile, Course, Kind, Lecture, MaterialInfo } from '@/types'
import { findByName } from '@/shared/utils/courseTree'
import { holdsFile } from '@/shared/utils/lectureProgress'
import { splitNames } from '@/shared/utils/splitNames'
import type { Media, ResolvedMedia } from '@/services/autoDownloader'

// The live tree's nodes for one course+kind
function existingNodes(kind: Kind, courses: Course[], course: string): Lecture[] {
  const node = courses.find((c) => c.name === course)
  return (kind === 'recitation' ? node?.recitations : node?.lectures) ?? []
}

// The name to send for a typed `name`: the matching node's own spelling (exact match first), else trimmed.
export function canonicalName(name: string, kind: Kind, courses: Course[], course: string): string {
  return findByName(existingNodes(kind, courses, course), name)?.name ?? name.trim()
}

// The live tree's node names for one course+kind — also the material row's dropdown options.
export function existingNames(kind: Kind, courses: Course[], course: string): string[] {
  return existingNodes(kind, courses, course).map((l) => l.name)
}

// The materials already attached to the node named `name`, [] if it has none or doesn't exist.
export function materialsOf(
  name: string,
  kind: Kind,
  courses: Course[],
  course: string,
): MaterialInfo[] {
  return findByName(existingNodes(kind, courses, course), name)?.materials ?? []
}

// The course's assignment names — the assignment row's dropdown options.
export function existingAssignmentNames(courses: Course[], course: string): string[] {
  return (courses.find((c) => c.name === course)?.assignments ?? []).map((a) => a.name)
}

// The files already in the assignment named `name`, [] if it has none or doesn't exist.
export function assignmentFilesOf(
  name: string,
  courses: Course[],
  course: string,
): AssignmentFile[] {
  return (
    courses.find((c) => c.name === course)?.assignments?.find((a) => a.name === name)?.files ?? []
  )
}

// True when `name` is an existing assignment of the course that the user marked done.
export function isAssignmentDone(name: string, courses: Course[], course: string): boolean {
  return (
    courses.find((c) => c.name === course)?.assignments?.find((a) => a.name === name)?.done ?? false
  )
}

// The course's lectures and recitations, whichever kind a row would save as.
function allNodes(courses: Course[], course: string): Lecture[] {
  const node = courses.find((c) => c.name === course)
  return [...(node?.lectures ?? []), ...(node?.recitations ?? [])]
}

// Whether a stored video or audio came from this discovery row, whatever its lecture is called now. A
// removed source keeps its ref, so it still counts.
export function sourceHeld(ref: string, courses: Course[], course: string): boolean {
  return allNodes(courses, course).some((l) => l.videoSource === ref || l.audioSource === ref)
}

// The node holding a video or audio stored from this discovery row, lectures first; undefined when none does.
export function sourceHolder(
  ref: string,
  courses: Course[],
  course: string,
): { name: string; kind: Kind } | undefined {
  const node = courses.find((c) => c.name === course)
  const from = (l: Lecture) => l.videoSource === ref || l.audioSource === ref
  const lecture = node?.lectures.find(from)
  if (lecture) return { name: lecture.name, kind: 'lecture' }
  const recitation = node?.recitations?.find(from)
  return recitation && { name: recitation.name, kind: 'recitation' }
}

// Whether a stored material came from this discovery row, whichever lecture or recitation it is filed
// under — the suggested name drifts to the next free lecture once the first file lands.
export function materialSourceHeld(ref: string, courses: Course[], course: string): boolean {
  return allNodes(courses, course).some((l) => l.materials.some((m) => m.source === ref))
}

// Whether the named node itself holds a material from this discovery row — the rule for a typed target
// (row green, bulk skip, landed); only the New view uses the course-wide `materialSourceHeld`.
export function materialHeldAt(
  ref: string,
  name: string,
  kind: Kind,
  courses: Course[],
  course: string,
): boolean {
  return materialsOf(name, kind, courses, course).some((m) => m.source === ref)
}

// Every node of the course holding a material from this discovery row, lectures first.
export function materialHolders(
  ref: string,
  courses: Course[],
  course: string,
): { name: string; kind: Kind }[] {
  const node = courses.find((c) => c.name === course)
  const held = (l: Lecture) => l.materials.some((m) => m.source === ref)
  return [
    ...(node?.lectures ?? []).filter(held).map((l) => ({ name: l.name, kind: 'lecture' as Kind })),
    ...(node?.recitations ?? [])
      .filter(held)
      .map((l) => ({ name: l.name, kind: 'recitation' as Kind })),
  ]
}

// The name an unedited material row should show: `guess` when it already holds the ref, else the first
// holder of the row's kind (any holder in a lectures-only course), else `guess`.
export function holderSuggestion(
  ref: string,
  guess: string,
  kind: Kind | undefined,
  courses: Course[],
  course: string,
): string {
  const names = materialHolders(ref, courses, course)
    .filter((h) => kind === undefined || h.kind === kind)
    .map((h) => h.name)
  return names.includes(guess) ? guess : (names[0] ?? guess)
}

// The "already on disk" rule for bulk skip and landed check; a material is held per target
// (`materialHeldAt`), as its row's green is. docs/DOWNLOADS.md has the rest.
export function hasResource(
  item: { ref?: string; media: Media; resolvedMedia?: Media | ResolvedMedia },
  name: string,
  kind: Kind,
  courses: Course[],
  course: string,
): boolean {
  const media = item.resolvedMedia ?? item.media
  if (media === 'material') {
    const { ref } = item
    // A ref-less caller (a manual download) or a source-less material never matches. Per target, like
    // the row's green: another lecture holding the ref does not make this one held.
    return ref !== undefined && materialHeldAt(ref, name, kind, courses, course)
  }
  if (media === 'assignment') {
    const { ref } = item
    // `name` is the assignment; `kind` means nothing to it. Several files share one assignment.
    return (
      ref !== undefined && assignmentFilesOf(name, courses, course).some((f) => f.source === ref)
    )
  }
  if (media !== 'video' && media !== 'audio') return false
  if (item.ref === undefined) return holdsSource(name, kind, courses, course)
  if (sourceHeld(item.ref, courses, course)) return true
  const node = findByName(existingNodes(kind, courses, course), name)
  return (
    node !== undefined &&
    !node.videoSource &&
    !node.audioSource &&
    holdsSource(name, kind, courses, course)
  )
}

// Whether the named node holds a source of either kind: a video, or an original audio (a fresh one replaces the other).
export function holdsSource(name: string, kind: Kind, courses: Course[], course: string): boolean {
  const node = findByName(existingNodes(kind, courses, course), name)
  return node ? holdsFile(node, 'video.mp4') || node.sourceIsAudio : false
}

// Whether downloading this row could replace a stored source (video or audio) — the overwrite confirm's and the bulk
// skip's rule. Unlike `hasResource` an unprobed 'unknown' counts: it may be a video, and a video PUT
// wipes the lecture's transcript and summary.
export function overwritesSource(
  item: { media: Media; resolvedMedia?: Media | ResolvedMedia },
  name: string,
  kind: Kind,
  courses: Course[],
  course: string,
): boolean {
  const media = item.resolvedMedia ?? item.media
  if (media === 'material' || media === 'assignment' || media === 'unsupported') return false
  return holdsSource(name, kind, courses, course)
}

// Whether the row's named lecture holds a video or audio from another source — the "different source" warning.
// Only the named node counts, not its split siblings.
export function holdsOtherSource(
  item: { ref?: string; media: Media; resolvedMedia?: Media | ResolvedMedia },
  name: string,
  kind: Kind,
  courses: Course[],
  course: string,
): boolean {
  const media = item.resolvedMedia ?? item.media
  return (
    (media === 'video' || media === 'audio') &&
    item.ref !== undefined &&
    overwritesSource(item, name, kind, courses, course) &&
    !hasResource(item, name, kind, courses, course)
  )
}

// A recording might split lazily into `${name}.1`/`.2` during download; returns whichever split
// siblings already exist on disk, so a whole-row download can warn before overwriting them.
export function splitSiblings(
  name: string,
  kind: Kind,
  courses: Course[],
  course: string,
): string[] {
  const names = existingNames(kind, courses, course)
  return splitNames(name).filter((n) => names.includes(n))
}

// Whether a bulk-run target is on disk — the durable answer a run reads its outcome from. The split
// siblings count: a zoom share queued as `name` lands as `name.1`/`.2`, and nothing else would see it.
export function targetLanded(
  target: { ref: string; name: string; kind: Kind; media: Media | 'unsupported' },
  courses: Course[],
  course: string,
): boolean {
  const { name, kind } = target
  // An unprobed 'unknown' target has no reliable on-disk target, so it never claims to have landed.
  if (target.media === 'unknown') return false
  // The target's recorded media is already the probe's answer, so it goes in as `resolvedMedia`.
  const item = { ref: target.ref, media: 'unknown' as const, resolvedMedia: target.media }
  // Every candidate goes through `hasResource`'s one rule — a sibling must hold the media itself, or a
  // bare node left by an earlier run reads as landed on a row the queue's own skip would not skip.
  // An assignment, a material and an audio never split, so only the name counts.
  const candidates =
    target.media === 'assignment' || target.media === 'material' || target.media === 'audio'
      ? [name]
      : [name, ...splitNames(name)]
  return candidates.some((n) => hasResource(item, n, kind, courses, course))
}
