import { createContext, useContext } from 'react'
import type { Course, RunKind } from '@/types'
import type { AddLecture } from '@/features/lectures/create/useAddLecture'

// One course group's course + add-lecture flow, reachable without prop-drilling.
export interface CourseGroupValue {
  course: Course
  add: AddLecture
  // Told when this course is renamed, so the tree keeps it open under its new name.
  onRenamed: (from: string, to: string) => void
  // The keys done when this group mounted (`doneSnapshot`), and which tracks show their studied items.
  studied: ReadonlySet<string>
  expanded: ReadonlySet<RunKind>
  toggleExpanded: (track: RunKind) => void
}

export const CourseGroupContext = createContext<CourseGroupValue | null>(null)

export function useCourseGroup(): CourseGroupValue {
  const ctx = useContext(CourseGroupContext)
  if (!ctx) throw new Error('useCourseGroup must be used within a <CourseGroup>')
  return ctx
}
