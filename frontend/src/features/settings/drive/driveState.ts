import type { DriveStatus } from '@/services/drive'

export type DriveState = 'unknown' | 'unavailable' | 'pending' | 'connected' | 'disconnected'

/** `failed` is the last check never reaching the backend: no state is claimed, and none is "checking". */
export function driveStateOf(status: DriveStatus | null, failed: boolean): DriveState {
  if (!status) return failed ? 'unavailable' : 'unknown'
  if (status.pending) return 'pending'
  return status.connected ? 'connected' : 'disconnected'
}
