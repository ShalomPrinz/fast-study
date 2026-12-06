import { describe, expect, it } from 'vitest'
import type { RunError } from '@/types'
import { summarySteps } from './summarySteps'

const err = (step: string, code: string | null = 'boom'): RunError => ({
  step,
  message: 'x',
  code,
  params: {},
  provider: null,
  blocked: false,
  retry: null,
})
const states = (rows: ReturnType<typeof summarySteps>) => rows.map((r) => `${r.id}:${r.state}`)

describe('summarySteps', () => {
  it('lists drive only when Drive is on, before any run', () => {
    expect(states(summarySteps(null, null, false))).toEqual(['summarize:pending', 'pdf:pending'])
    expect(states(summarySteps(null, null, true))).toEqual([
      'summarize:pending',
      'pdf:pending',
      'drive:pending',
    ])
  })

  it('takes the chain from the run, whatever the setting', () => {
    const run = { step: 'pdf', steps: ['summarize', 'pdf'] }
    expect(states(summarySteps(run, null, true))).toEqual(['summarize:done', 'pdf:running'])
  })

  it('marks earlier steps done, the running one running, later ones pending', () => {
    const run = { step: 'pdf', steps: ['summarize', 'pdf', 'drive'] }
    expect(states(summarySteps(run, null, false))).toEqual([
      'summarize:done',
      'pdf:running',
      'drive:pending',
    ])
  })

  it('falls back to the default chain for a run without steps', () => {
    expect(states(summarySteps({ step: 'summarize' }, null, false))).toEqual([
      'summarize:running',
      'pdf:pending',
    ])
  })

  it('fails the error step with earlier ones done', () => {
    expect(states(summarySteps(null, err('pdf'), true))).toEqual([
      'summarize:done',
      'pdf:failed',
      'drive:pending',
    ])
  })

  it('shows quota on a quota failure', () => {
    expect(states(summarySteps(null, err('summarize', 'gemini_quota_exhausted'), false))[0]).toBe(
      'summarize:quota',
    )
  })

  it('a run outranks the previous error', () => {
    const run = { step: 'summarize', steps: ['summarize', 'pdf'] }
    expect(states(summarySteps(run, err('pdf'), false))).toEqual([
      'summarize:running',
      'pdf:pending',
    ])
  })

  it('leaves everything pending for an error step outside the chain', () => {
    expect(states(summarySteps(null, err('drive'), false))).toEqual([
      'summarize:pending',
      'pdf:pending',
    ])
  })
})
