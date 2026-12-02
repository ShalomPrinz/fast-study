import { useEffect, useState } from 'react'
import type { Course, RunKind } from '@/types'
import { doneSnapshot, renameInSnapshot } from './foldTrack'
import { useAddLecture } from '@/features/lectures/create/useAddLecture'
import { useItemRenames } from '@/features/lectures/ItemRenamesContext'
import { CourseGroupContext } from './CourseGroupContext'
import { LectureListProvider } from './LectureListContext'
import CourseHeader from './CourseHeader'
import CourseOverviewRow from './CourseOverviewRow'
import CourseMergedRow from './CourseMergedRow'
import LectureList from './LectureList'
import AddLectureInput from './AddLectureInput'
import RecitationsGroup from './RecitationsGroup'
import AssignmentsGroup from './AssignmentsGroup'
import '@/styles/sidebar-tree.css'
import './CourseGroup.css'

export default function CourseGroup({
  course,
  onRenamed,
  onSwitch,
}: {
  course: Course
  onRenamed: (from: string, to: string) => void
  onSwitch: () => void
}) {
  const add = useAddLecture(course)
  // Both live as long as this group, which remounts per course, so each course open starts folded.
  const [studied, setStudied] = useState<ReadonlySet<string>>(() => doneSnapshot(course))
  // A renamed item keeps its place in the fold under its new name.
  const { subscribe } = useItemRenames()
  useEffect(
    () =>
      subscribe((c, kind, from, to) => {
        if (c === course.name) setStudied((prev) => renameInSnapshot(prev, kind, from, to))
      }),
    [subscribe, course.name],
  )
  const [expanded, setExpanded] = useState<ReadonlySet<RunKind>>(new Set())
  const toggleExpanded = (track: RunKind) =>
    setExpanded((prev) => {
      const next = new Set(prev)
      if (!next.delete(track)) next.add(track)
      return next
    })

  return (
    <CourseGroupContext.Provider
      value={{ course, add, onRenamed, studied, expanded, toggleExpanded }}
    >
      <div className="course-group">
        <CourseHeader onSwitch={onSwitch} />

        <ul className="lecture-list">
          <CourseOverviewRow />
          <CourseMergedRow />
          <LectureListProvider kind="lecture">
            <LectureList />
            <AddLectureInput />
          </LectureListProvider>

          {/* A lectures-only course lists its recitations among the lectures above. */}
          {!course.lectures_only && <RecitationsGroup />}

          <AssignmentsGroup />
        </ul>
      </div>
    </CourseGroupContext.Provider>
  )
}
