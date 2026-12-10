import type { ErrorParams } from '@/shared/i18n/serviceErrors'
import { serviceErrorText } from '@/shared/i18n/serviceErrors'

// The catalog sentence for why a row can't be downloaded, from an item's `unsupported` or a run target's code and params; null when there is none.
export function unsupportedReason(
  reason: { code?: string; params?: ErrorParams | null } | null | undefined,
): string | null {
  if (!reason?.code) return null
  return serviceErrorText({ message: '', code: reason.code, params: reason.params ?? null })
}
