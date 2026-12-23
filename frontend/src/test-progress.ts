import type { LectureProgress } from '@/types'

// A lecture's `progress` for fixtures whose test reads none of it; override the fields a test does read.
export const NO_PROGRESS: LectureProgress = {
  hasSource: false,
  complete: false,
  pending: false,
  nextStep: null,
  summaryFromMaterials: false,
  stages: [],
}
