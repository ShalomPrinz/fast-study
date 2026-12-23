import { msg } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'
import type { Stage, Step } from '@/types'

// Labels are message descriptors, not strings: this table is module-level, so it is built once,
// before a locale exists. Rendering sites resolve them against the active catalog.

// `stageLabel` names the stage both pending and done; `runningLabel` replaces it only while the step
// is in flight. There is deliberately no past-tense third form — a done row reuses `stageLabel`.
interface StageLabels {
  stageLabel: MessageDescriptor
  runningLabel?: MessageDescriptor
  actionLabel?: MessageDescriptor
}

// Which stages a lecture has, their order and their files come with it, in `progress.stages`.
export const STEP_LABELS: Record<Step, StageLabels> = {
  audio: {
    stageLabel: msg`Audio`,
    runningLabel: msg`Extracting audio`,
    actionLabel: msg`Extract Audio`,
  },
  prepare: {
    stageLabel: msg`Prepare audio`,
    runningLabel: msg`Preparing audio`,
    actionLabel: msg`Prepare Audio`,
  },
  transcribe: {
    stageLabel: msg`Transcript`,
    runningLabel: msg`Transcribing`,
    actionLabel: msg`Transcribe`,
  },
  summarize: {
    stageLabel: msg`Summary`,
    runningLabel: msg`Summarizing`,
    actionLabel: msg`Summarize`,
  },
  pdf: {
    stageLabel: msg`PDF`,
    runningLabel: msg`Exporting PDF`,
    actionLabel: msg`Export PDF`,
  },
  drive: {
    stageLabel: msg`Drive`,
    runningLabel: msg`Uploading to Drive`,
    actionLabel: msg`Upload to Drive`,
  },
}

const VIDEO_LABELS: StageLabels = { stageLabel: msg`Video` }

export function labelsOf(stage: Stage): StageLabels {
  return stage.step ? STEP_LABELS[stage.step] : VIDEO_LABELS
}

// Whether an in-flight entry's step is a pipeline stage's; the figures step and the assignments' are not.
export function isStageStep(step: string): step is Step {
  return step in STEP_LABELS
}

// The graph-cropping run is no stage, so it has no row; this is its running label.
export const FIGURES_RUNNING_LABEL = msg`Cropping the images…`

// A step's 1-based place among the steps of `stages`, and their count — `video.mp4` is the input, not a
// step, so the lecture header and the runner rail number the same step alike.
export function stepPosition(
  stages: Stage[],
  step: string,
): { number: number; count: number } | null {
  const steps = stages.filter((s) => s.step)
  const index = steps.findIndex((s) => s.step === step)
  return index < 0 ? null : { number: index + 1, count: steps.length }
}
