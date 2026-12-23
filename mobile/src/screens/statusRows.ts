import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import type { UploadEntry } from '@/services/upload'

// The Status rows' decisions, apart from their markup so they can be tested.

const UNREADABLE = msg`The phone can't read this file anymore. Pick or share it again.`
const ANDROID_STOPPED = msg`Android stopped the upload. Send it again later.`

// The upload refusals worth their own sentence (docs/ERROR-CODES.md); anything else reads generic.
export const UPLOAD_FAILURES: Record<string, MessageDescriptor> = {
  file_locked: msg`A file of this lecture is open on the computer. Close it and send again.`,
  name_reserved: msg`This name is reserved on the computer. Send it under another name.`,
  course_not_found: msg`The course is gone from the computer.`,
  material_type_unsupported: msg`FastStudy doesn't take one of these file types.`,
  gateway_offline: msg`The computer stopped answering.`,
  // The phone's own (gateway.ts PHONE_UPLOAD_CODES): a file it cannot read, or Android stopping the upload.
  file_unknown: UNREADABLE,
  file_unreadable: UNREADABLE,
  upload_start_failed: ANDROID_STOPPED,
  upload_not_allowed: ANDROID_STOPPED,
  upload_time_limit: ANDROID_STOPPED,
}
export const GENERIC_UPLOAD_FAILURE = msg`The upload didn't finish. Send the files again.`

export function uploadFailure(code: string | null | undefined): MessageDescriptor {
  return code && Object.hasOwn(UPLOAD_FAILURES, code)
    ? UPLOAD_FAILURES[code]
    : GENERIC_UPLOAD_FAILURE
}

// The share sent, 0 to 1, capped since a provider's size can be stale; null when the size is unknown.
export function uploadShare(entry: Pick<UploadEntry, 'sent' | 'total'>): number | null {
  return entry.total ? Math.min(1, entry.sent / entry.total) : null
}
