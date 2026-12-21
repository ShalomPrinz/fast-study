import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import type { Course, Kind } from '@/types'
import { GatewayError } from '@/services/gateway'
import { findByName, lectureExists } from '@/services/share'
import type { UploadPlan } from '@/services/upload'

// The share form's decisions, apart from its markup so they can be tested.

// The download's refusals worth their own sentence (docs/ERROR-CODES.md); anything else reads generic.
export const DOWNLOAD_FAILURES: Record<string, MessageDescriptor> = {
  moodle_busy: msg`The computer is busy with Moodle right now. Try again in a moment.`,
  link_not_a_video: msg`This link isn't a video FastStudy can download.`,
  link_dead: msg`This link doesn't open. Check it and share it again.`,
  autodl_unreachable: msg`FastStudy's downloader isn't answering on the computer.`,
  gateway_service_unavailable: msg`FastStudy's downloader isn't running on the computer.`,
}
export const GENERIC_DOWNLOAD_FAILURE = msg`The download didn't start. Try again.`
// `invalid_request` names its `field`; only the name is the user's to fix here.
export const BAD_NAME = msg`This name can't be used. Try another.`

export function downloadFailure(err: unknown): MessageDescriptor {
  if (!(err instanceof GatewayError)) return GENERIC_DOWNLOAD_FAILURE
  if (err.code === 'invalid_request' && err.params.field === 'lecture') return BAD_NAME
  return Object.hasOwn(DOWNLOAD_FAILURES, err.code)
    ? DOWNLOAD_FAILURES[err.code]
    : GENERIC_DOWNLOAD_FAILURE
}

// A lectures-only course offers no choice: a lecture, unless `name` is an existing recitation's, which
// stays one (the tree keeps it in `recitations`). Exact names win, as in the desktop's `lecturesOnlyKind`.
export function kindFor(course: Course | undefined, kind: Kind, name: string): Kind {
  if (!course?.lectures_only) return kind
  const lectures = course.lectures
  const recitations = course.recitations ?? []
  const trimmed = name.trim()
  if (lectures.some((l) => l.name.trim() === trimmed)) return 'lecture'
  if (recitations.some((l) => l.name.trim() === trimmed)) return 'recitation'
  return findByName(recitations, name) && !findByName(lectures, name) ? 'recitation' : 'lecture'
}

// Why Upload or Download is disabled, first reason first; null when it can be pressed.
export type Blocked = 'busy' | 'course' | 'name'
export function blockedBy(busy: boolean, course: string | null, name: string): Blocked | null {
  if (busy) return 'busy'
  if (!course) return 'course'
  if (!name.trim()) return 'name'
  return null
}

// What sending into an existing lecture does: a source replaces its source, materials alone join it.
export type Existing = 'replace' | 'add'
export function existingTarget(
  url: string | null,
  plan: UploadPlan | null,
  course: Course | undefined,
  kind: Kind,
  name: string,
): Existing | null {
  if (!lectureExists(course, kind, name)) return null
  if (url !== null || plan?.source) return 'replace'
  return plan ? 'add' : null
}
