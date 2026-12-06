import type { Course } from '@/types'

// Courses with a source first, then source-less ones; each group keeps the tree's order.
export function sortCourses(courses: readonly Course[]): Course[] {
  return [...courses.filter((c) => c.source_url), ...courses.filter((c) => !c.source_url)]
}

// Case-insensitive name contains; a blank filter keeps all.
export function filterCourses(courses: readonly Course[], query: string): Course[] {
  const q = query.trim().toLowerCase()
  return q ? courses.filter((c) => c.name.toLowerCase().includes(q)) : [...courses]
}
