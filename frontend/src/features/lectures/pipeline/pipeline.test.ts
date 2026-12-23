import { describe, it, expect } from 'vitest'
import type { Stage, Step } from '@/types'
import { isStageStep, labelsOf, stepPosition, STEP_LABELS } from './pipeline'

const stage = (step: Step | null): Stage => ({
  file: 'audio.mp3',
  step,
  input: null,
  done: false,
  skipped: false,
  ready: true,
  timing: null,
})

describe('stepPosition', () => {
  const stages = [null, 'audio', 'transcribe', 'summarize'].map((s) => stage(s as Step | null))

  it('numbers steps without counting the video', () => {
    expect(stepPosition(stages, 'audio')).toEqual({ number: 1, count: 3 })
    expect(stepPosition(stages, 'summarize')).toEqual({ number: 3, count: 3 })
  })

  it('has no place for a step the lecture does not show', () => {
    expect(stepPosition(stages, 'drive')).toBeNull()
  })
})

describe('labels', () => {
  it('names the video by its missing step and every other row by its own', () => {
    expect(labelsOf(stage('prepare'))).toBe(STEP_LABELS.prepare)
    expect(labelsOf(stage(null)).stageLabel.message).toBe('Video')
  })

  it('tells a stage step from the other steps a run can be on', () => {
    expect(isStageStep('prepare')).toBe(true)
    expect(isStageStep('figures')).toBe(false)
    expect(isStageStep('solution_pdf')).toBe(false)
  })
})
