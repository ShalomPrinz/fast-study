import type { FileName, RemovableFile, RunError, Stage } from '@/types'
import type { StatusNodeState } from '@/shared/components/StatusNode'
import { isQuotaError } from '@/shared/utils/runError'

// A pipeline row's glyph: a removed file wins, then the file, then a running step, then the lecture's
// last error when its `step` names this row — the backend's word, never a guess from which file is missing.
export function stepState(
  removed: boolean,
  exists: boolean,
  isRunning: boolean,
  step: string | null,
  error: RunError | null,
): StatusNodeState {
  if (removed) return 'removed'
  if (exists) return 'done'
  if (isRunning) return 'running'
  if (step && error?.step === step) return isQuotaError(error.code) ? 'quota' : 'failed'
  return 'pending'
}

export type StageControl = 'removed' | 'rotate' | 'skipped' | 'run' | 'not-provided' | null

// The one thing at a pipeline row's end; a removed file shows only its label, with no action.
export function stageControl(row: {
  removed: boolean
  exists: boolean
  running: boolean
  skipped: boolean
  hasStep: boolean
  canRotate: boolean
}): StageControl {
  if (row.removed) return 'removed'
  if (row.exists) return row.hasStep && row.canRotate ? 'rotate' : null
  if (row.skipped) return row.running ? null : 'skipped'
  if (!row.hasStep) return 'not-provided'
  return row.running ? null : 'run'
}

export type StepBlocker = 'drive-off' | 'removed' | 'original-removed' | 'missing' | null

// Why a row's step would be refused; blocks Run and Rotate alike, which deletes first.
export function stepBlocker(
  stage: Pick<Stage, 'step' | 'input' | 'ready'>,
  removed: RemovableFile[],
  driveEnabled: boolean,
): StepBlocker {
  if (stage.step === 'drive' && !driveEnabled) return 'drive-off'
  if (stage.ready) return null
  if ((removed as string[]).includes(stage.input ?? '')) return 'removed'
  // The original audio is never listed in `removed`, and its row shows only if there is or was one.
  return stage.input === 'source_audio' ? 'original-removed' : 'missing'
}

// Whether the lecture page folds the rows away as "Summary ready": a pending Drive upload doesn't hold that back,
// a missing summary does, since a rotate that could not delete a locked PDF leaves the old one behind.
export function pipelineCollapsed(lecture: {
  summaryExists: boolean
  complete: boolean
  pdfExists: boolean
}): boolean {
  return lecture.summaryExists && (lecture.complete || lecture.pdfExists)
}

// A rotate deletes its file and all after it: any but Drive's takes the PDF, so the page itself shows the run.
export function rotateClosesSteps(file: FileName): boolean {
  return file !== 'drive_url.txt'
}
