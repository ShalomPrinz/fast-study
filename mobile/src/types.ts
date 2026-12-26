// The one boundary to the desktop's types: type-only, so no frontend/ runtime code reaches the app.
import type { Course as DesktopCourse, StoredLecture } from '../../frontend/src/types'

export type {
  CourseSummary,
  Kind,
  ErrorParams,
  RunnerStatus,
  ServiceFailure,
} from '../../frontend/src/types'

// The phone reads the database's tree, whose lectures carry no `progress`.
export type Lecture = StoredLecture
export type Course = DesktopCourse<StoredLecture>
