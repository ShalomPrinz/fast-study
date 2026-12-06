import type { RunError } from '@/types'
import type { StatusNodeState } from '@/shared/components/StatusNode'
import { isQuotaError } from '@/shared/utils/runError'

export type SummaryStepId = 'summarize' | 'pdf' | 'drive'

export interface SummaryStepRow {
  id: SummaryStepId
  state: StatusNodeState
}

const IDS: SummaryStepId[] = ['summarize', 'pdf', 'drive']

/**
 * The merge summary's step list. The chain is the run's own `steps` while it runs, else summarize and pdf
 * plus drive when Drive is on. A run puts earlier steps done and its step running; with no run, an error
 * puts earlier steps done and its step failed; the rest are pending. A quota error shows the quota glyph.
 */
export function summarySteps(
  run: { step: string; steps?: string[] } | null,
  error: RunError | null,
  driveEnabled: boolean,
): SummaryStepRow[] {
  const known = (run?.steps ?? []).filter((s): s is SummaryStepId =>
    IDS.includes(s as SummaryStepId),
  )
  const ids = run?.steps ? known : IDS.filter((id) => id !== 'drive' || driveEnabled)
  const current = run ? run.step : (error?.step ?? null)
  const at = current === null ? -1 : ids.indexOf(current as SummaryStepId)
  const stuck: StatusNodeState =
    !run && error && isQuotaError(error.code) ? 'quota' : run ? 'running' : 'failed'
  return ids.map((id, i) => ({
    id,
    state: at < 0 ? 'pending' : i < at ? 'done' : i === at ? stuck : 'pending',
  }))
}
