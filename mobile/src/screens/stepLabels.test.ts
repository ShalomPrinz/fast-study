import { describe, expect, it } from 'vitest'
import { formatBytes, formatElapsed, stepLabel } from './stepLabels'

describe('stepLabel', () => {
  it('knows every runner step and none of Object.prototype', () => {
    for (const step of [
      'audio',
      'prepare',
      'transcribe',
      'summarize',
      'pdf',
      'drive',
      'merge_pdf',
    ]) {
      expect(stepLabel(step)).not.toBeNull()
    }
    expect(stepLabel('toString')).toBeNull()
    expect(stepLabel('a_new_step')).toBeNull()
  })
})

describe('formatElapsed', () => {
  it('shows m:ss under an hour and h:mm:ss from an hour on', () => {
    expect(formatElapsed(0)).toBe('0:00')
    expect(formatElapsed(65_999)).toBe('1:05')
    expect(formatElapsed(3_599_000)).toBe('59:59')
    expect(formatElapsed(3_600_000)).toBe('1:00:00')
    expect(formatElapsed(36_125_000)).toBe('10:02:05')
  })

  it('clamps a start ahead of the phone clock to zero', () => {
    expect(formatElapsed(-5000)).toBe('0:00')
  })
})

describe('formatBytes', () => {
  it('steps by 1000, with one decimal below 100 of a unit', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(999)).toBe('999 B')
    expect(formatBytes(1000)).toBe('1.0 KB')
    expect(formatBytes(15_400_000)).toBe('15.4 MB')
    expect(formatBytes(250_600_000)).toBe('251 MB')
  })

  it('stays in GB past the last unit', () => {
    expect(formatBytes(2_500_000_000_000)).toBe('2500 GB')
  })
})
