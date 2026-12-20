import type { FileStatus, MaterialInfo } from '@/types'
import { visiblePipeline } from './pipeline'
import { attachedMaterials, type SupportedExtensions } from '@/shared/utils/materials'
import { filesComplete, skippedStage, stagePrereqMet } from '@/shared/utils/lectureProgress'

// Whether Run Remaining would do anything: the backend's `next_step` (the first enabled, non-skipped
// step whose output is missing, none once complete) must exist and have its input, or the run fails.
export function canRunRemaining(
  files: FileStatus,
  allMaterials: MaterialInfo[],
  driveEnabled: boolean,
  supported: SupportedExtensions,
  hasSourceAudio = false,
): boolean {
  // Until the support read answers, no material counts: it may turn out unsupported, and the run would fail.
  const materials = supported === null ? [] : attachedMaterials(allMaterials, supported)
  if (filesComplete(files, driveEnabled)) return false
  const next = visiblePipeline(true, files, hasSourceAudio).find(
    (p) =>
      p.step &&
      (driveEnabled || p.step !== 'drive') &&
      !files[p.file].exists &&
      !skippedStage(p.file, files, materials, hasSourceAudio),
  )
  return !!next && stagePrereqMet(next, files, materials, hasSourceAudio)
}
