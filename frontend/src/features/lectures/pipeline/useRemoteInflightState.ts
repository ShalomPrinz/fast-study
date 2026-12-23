import type { Step, TimingStats, Kind, FileStatus, Stage } from '@/types'
import { isStageStep } from './pipeline'
import { useRunnerStatus } from '@/shared/contexts/RunnerStatusContext'
import { useTimingStats } from '@/shared/hooks/useTimingStats'

export interface RemoteInflight {
  step: Step
  startedAt: number
  timingStats: TimingStats | null
  completedFraction: number
}

interface Args {
  course: string
  lecture: string
  kind: Kind
  files: FileStatus | null
  stages: Stage[]
  transcribePartial: { completed: number; total: number } | null
}

// Render descriptor for this lecture's in_flight entry; null when it isn't in flight.
export function useRemoteInflightState({
  course,
  lecture,
  kind,
  files,
  stages,
  transcribePartial,
}: Args): RemoteInflight | null {
  const { getInFlight } = useRunnerStatus()
  const entry = getInFlight(course, lecture, kind)
  const step = entry && isStageStep(entry.step) ? entry.step : null

  const timing = step && stages.find((s) => s.step === step)?.timing
  const timingStats = useTimingStats(timing?.operation ?? null, timing?.bytes ?? 0)

  if (!step || !entry) return null

  const startedAtMs = Date.parse(entry.startedAt)

  let completedFraction = 0
  if (
    step === 'transcribe' &&
    files?.['transcript.partial.txt'].exists &&
    transcribePartial &&
    transcribePartial.total > 0
  ) {
    completedFraction = transcribePartial.completed / transcribePartial.total
  }

  return {
    step,
    startedAt: Number.isFinite(startedAtMs) ? startedAtMs : Date.now(),
    timingStats,
    completedFraction,
  }
}
