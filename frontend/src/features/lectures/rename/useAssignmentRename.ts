import { useState } from 'react'
import { renameAssignment } from '@/services/database'
import { toastFailure } from '@/shared/utils/failure'
import { useInlineEdit } from '@/features/lectures/inline-edit/useInlineEdit'
import { useCourseTreeContext } from '@/shared/contexts/CourseTreeContext'
import { useRunnerStatus } from '@/shared/contexts/RunnerStatusContext'
import { useCourseJobs } from '@/shared/contexts/DownloadJobsContext'
import { assignmentNotFound } from '@/shared/utils/notFound'
import { useItemRenames } from '@/features/lectures/ItemRenamesContext'
import { assignmentRoute } from '@/shared/utils/url'
import { isAssignmentRenameLocked } from './renameLock'
import { renameAndFollow } from './renameFlow'
import { useNavigate } from 'react-router-dom'

// One assignment's inline rename, shared by the sidebar row and the page title; same shape as
// `useLectureRename`. `follow` is whether the open page is this assignment.
export function useAssignmentRename(course: string, assignment: string, follow: boolean) {
  const navigate = useNavigate()
  const { refreshUntil } = useCourseTreeContext()
  const { status } = useRunnerStatus()
  const jobs = useCourseJobs(course)
  const { announce } = useItemRenames()
  const [renaming, setRenaming] = useState(false)
  const [pendingName, setPendingName] = useState<string | null>(null)
  const edit = useInlineEdit(renaming ? assignment : null)
  // A guide run, a file extraction or a download writes by the name it was given.
  const locked = isAssignmentRenameLocked(status, jobs, course, assignment)

  function start() {
    if (locked) return
    setRenaming(true)
    edit.setValue(assignment)
  }

  function cancel() {
    setRenaming(false)
    edit.setValue('')
  }

  async function commit() {
    const name = edit.value.trim()
    cancel()
    if (!name || name === assignment || locked) return
    try {
      await renameAndFollow({
        typed: name,
        rename: () => renameAssignment(course, assignment, name),
        refresh: (effective) =>
          refreshUntil((tree) => !assignmentNotFound(tree, course, effective)),
        follow: (effective) => {
          announce(course, 'assignment', assignment, effective)
          if (follow) navigate(assignmentRoute(course, effective), { replace: true })
        },
        show: setPendingName,
      })
    } catch (e) {
      toastFailure(e)
    }
  }

  return { renaming, edit, locked, pendingName, actions: { start, cancel, commit } }
}
