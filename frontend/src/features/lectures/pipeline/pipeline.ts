import { msg } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'
import type { Step, FileName, FileStatus } from '@/types'

// Labels are message descriptors, not strings: this table is module-level, so it is built once,
// before a locale exists. Rendering sites resolve them against the active catalog.

// `stageLabel` names the stage both pending and done; `runningLabel` replaces it only while the step
// is in flight. There is deliberately no past-tense third form — a done row reuses `stageLabel`.
export const PIPELINE: Array<{
  file: FileName
  stageLabel: MessageDescriptor
  step?: Step
  runningLabel?: MessageDescriptor
  actionLabel?: MessageDescriptor
  prereq?: FileName
}> = [
  { file: 'video.mp4', stageLabel: msg`Video` },
  {
    file: 'audio.mp3',
    stageLabel: msg`Audio`,
    step: 'audio',
    runningLabel: msg`Extracting audio`,
    actionLabel: msg`Extract Audio`,
    prereq: 'video.mp4',
  },
  {
    file: 'transcript.txt',
    stageLabel: msg`Transcript`,
    step: 'transcribe',
    runningLabel: msg`Transcribing`,
    actionLabel: msg`Transcribe`,
    prereq: 'audio.mp3',
  },
  {
    file: 'summary.md',
    stageLabel: msg`Summary`,
    step: 'summarize',
    runningLabel: msg`Summarizing`,
    actionLabel: msg`Summarize`,
    prereq: 'transcript.txt',
  },
  {
    file: 'summary.pdf',
    stageLabel: msg`PDF`,
    step: 'pdf',
    runningLabel: msg`Exporting PDF`,
    actionLabel: msg`Export PDF`,
    prereq: 'summary.md',
  },
  {
    file: 'drive_url.txt',
    stageLabel: msg`Drive`,
    step: 'drive',
    runningLabel: msg`Uploading to Drive`,
    actionLabel: msg`Upload to Drive`,
    prereq: 'summary.pdf',
  },
]

// An original audio's own step: it fills the `audio` slot (same `audio.mp3`) in place of Extract audio, and it needs no
// prerequisite row since it is shown only when the audio source exists.
export const PREPARE_STAGE: (typeof PIPELINE)[number] = {
  file: 'audio.mp3',
  stageLabel: msg`Prepare audio`,
  step: 'prepare',
  runningLabel: msg`Preparing audio`,
  actionLabel: msg`Prepare Audio`,
}

// The stage owning a step, for the steps no lecture shows both of.
export function stageOf(step: string): (typeof PIPELINE)[number] | undefined {
  return [...PIPELINE, PREPARE_STAGE].find((p) => p.step === step)
}

// The stages a lecture shows: Drive is dropped while off, as the backend does, unless the lecture was
// already uploaded. A lecture with an original audio shows Prepare audio in place of the Video and
// Extract audio rows.
export function visiblePipeline(
  driveEnabled: boolean,
  files: FileStatus,
  hasSourceAudio = false,
): typeof PIPELINE {
  const base = hasSourceAudio
    ? PIPELINE.filter((p) => p.file !== 'video.mp4').map((p) =>
        p.step === 'audio' ? PREPARE_STAGE : p,
      )
    : PIPELINE
  if (driveEnabled || files['drive_url.txt'].exists) return base
  return base.filter((p) => p.step !== 'drive')
}

// The graph-cropping run is no stage, so it has no `PIPELINE` row; this is its running label.
export const FIGURES_RUNNING_LABEL = msg`Cropping the images…`

const STEP_FILE_MUT: Partial<Record<Step, FileName>> = {}
const STEP_INPUT_FILE_MUT: Partial<Record<Step, FileName>> = {}
const STEP_LABEL_MUT: Partial<Record<Step, MessageDescriptor>> = {}
const STEP_SET_MUT = new Set<string>()

for (const p of [...PIPELINE, PREPARE_STAGE]) {
  if (!p.step) continue
  STEP_FILE_MUT[p.step] = p.file
  if (p.prereq) STEP_INPUT_FILE_MUT[p.step] = p.prereq
  if (p.actionLabel) STEP_LABEL_MUT[p.step] = p.actionLabel
  STEP_SET_MUT.add(p.step)
}

export const STEP_FILE: Partial<Record<Step, FileName>> = STEP_FILE_MUT
export const STEP_INPUT_FILE: Partial<Record<Step, FileName>> = STEP_INPUT_FILE_MUT
export const STEP_LABEL: Partial<Record<Step, MessageDescriptor>> = STEP_LABEL_MUT
export const STEP_SET: Set<string> = STEP_SET_MUT

// A step's 1-based place among the steps of `stages`, and their count — `video.mp4` is the input, not a
// step, so the lecture header and the runner rail number the same step alike.
export function stepPosition(
  stages: typeof PIPELINE,
  step: string,
): { number: number; count: number } | null {
  const steps = stages.filter((p) => p.step)
  const index = steps.findIndex((p) => p.step === step)
  return index < 0 ? null : { number: index + 1, count: steps.length }
}
