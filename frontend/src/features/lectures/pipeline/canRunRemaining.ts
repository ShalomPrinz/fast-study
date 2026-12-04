import type { FileStatus, MaterialInfo } from '@/types'
import { PIPELINE } from './pipeline'
import { filesComplete, skippedStage, stagePrereqMet } from '@/shared/utils/lectureProgress'

// Whether Run Remaining would do anything: the backend's `next_step` (the first enabled, non-skipped
// step whose output is missing, none once complete) must exist and have its input, or the run fails.
export function canRunRemaining(
  files: FileStatus,
  materials: MaterialInfo[],
  driveEnabled: boolean,
): boolean {
  if (filesComplete(files, driveEnabled)) return false
  const next = PIPELINE.find(
    (p) =>
      p.step &&
      (driveEnabled || p.step !== 'drive') &&
      !files[p.file].exists &&
      !skippedStage(p.file, files, materials),
  )
  return !!next && stagePrereqMet(next, files, materials)
}
