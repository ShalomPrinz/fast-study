import type { Step, TimingStats, Kind, FileStatus, MaterialInfo, SourceAudio } from '@/types'
import { STEP_SET } from './pipeline'
import { timingKey } from './timingKey'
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
  materials: MaterialInfo[]
  sourceAudio: SourceAudio | null
  sourceIsAudio: boolean
  transcribePartial: { completed: number; total: number } | null
}

// Render descriptor for this lecture's in_flight entry; null when it isn't in flight.
export function useRemoteInflightState({
  course,
  lecture,
  kind,
  files,
  materials,
  sourceAudio,
  sourceIsAudio,
  transcribePartial,
}: Args): RemoteInflight | null {
  const { getInFlight } = useRunnerStatus()
  const entry = getInFlight(course, lecture, kind)
  const step = entry && STEP_SET.has(entry.step) ? (entry.step as Step) : null

  const key = step && files ? timingKey(step, files, materials, sourceAudio, sourceIsAudio) : null
  const timingStats = useTimingStats(key?.operation ?? null, key?.bytes ?? 0)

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
