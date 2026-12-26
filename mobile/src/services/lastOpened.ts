import type { LibraryCourse } from './library'

// The course whose summary this phone opened last, from any screen, which Home then shows first.

const KEY = 'lastOpenedCourse'

export function lastOpenedCourse(): string | null {
  try {
    return localStorage.getItem(KEY)
  } catch {
    return null
  }
}

export function rememberOpened(course: string): void {
  try {
    localStorage.setItem(KEY, course)
  } catch {
    // A closed store only leaves Home in the usual order.
  }
}

// `courses` with the one named `name` first and the rest as they were; as given when it is not there.
export function courseFirst(courses: LibraryCourse[], name: string | null): LibraryCourse[] {
  const first = courses.find((course) => course.name === name)
  return first ? [first, ...courses.filter((course) => course !== first)] : courses
}
