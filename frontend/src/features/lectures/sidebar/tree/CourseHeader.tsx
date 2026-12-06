import { useState } from 'react'
import { useMatch, useNavigate } from 'react-router-dom'
import { Trans, useLingui } from '@lingui/react/macro'
import { renameCourse } from '@/services/database'
import { toast } from '@/services/toaster'
import { toastFailure } from '@/shared/utils/failure'
import { useSelection } from '@/features/lectures/navigation/useSelection'
import { useShiftHeld } from './useShiftHeld'
import { useInlineEdit } from '@/features/lectures/inline-edit/useInlineEdit'
import { useCourseTreeContext } from '@/shared/contexts/CourseTreeContext'
import Icon from '@/shared/components/Icon'
import Tooltip from '@/shared/components/Tooltip'
import InlineEditInput from '@/features/lectures/inline-edit/InlineEditInput'
import { trackProgress } from '@/features/lectures/study/studyProgress'
import { lectureTrack } from '@/shared/utils/courseTree'
import { isCourseRenameLocked } from '@/features/lectures/rename/renameLock'
import { isRenameKey } from '@/features/lectures/rename/renameKey'
import { renameAndFollow } from '@/features/lectures/rename/renameFlow'
import { renameFollowTarget } from '@/features/lectures/rename/renameFollow'
import { courseNotFound } from '@/shared/utils/notFound'
import { useRunnerStatus } from '@/shared/contexts/RunnerStatusContext'
import { useCourseDownloading } from '@/features/downloads/bulk/SectionRunsContext'
import { ROUTES, routeParam } from '@/shared/utils/routes'
import { useCourseGroup } from './CourseGroupContext'
import TreeProgress from './TreeProgress'
import '@/styles/sidebar-tree.css'
import './CourseHeader.css'

// Frozen at the top of the pane while the tree scrolls; a button row above the plain title swaps the pane to the course list.
export default function CourseHeader({ onSwitch }: { onSwitch: () => void }) {
  const { t } = useLingui()
  const { course, add, onRenamed } = useCourseGroup()
  const { selected, onSelect } = useSelection()
  const { refreshUntil } = useCourseTreeContext()
  const { status } = useRunnerStatus()
  const downloading = useCourseDownloading(course.name)
  const navigate = useNavigate()
  const overviewOpen = routeParam(useMatch(ROUTES.overview)?.params.course) === course.name
  const assignmentMatch = useMatch(ROUTES.assignment)
  const openAssignment =
    assignmentMatch && routeParam(assignmentMatch.params.course) === course.name
      ? routeParam(assignmentMatch.params.assignment)
      : null
  const mergedOpen = routeParam(useMatch(ROUTES.merged)?.params.course) === course.name
  const mergedNewOpen = routeParam(useMatch(ROUTES.mergedNew)?.params.course) === course.name
  const mergedPdfMatch = useMatch(ROUTES.mergedPdf)
  const openMerged =
    mergedPdfMatch && routeParam(mergedPdfMatch.params.course) === course.name
      ? routeParam(mergedPdfMatch.params.name)
      : null
  // A course rename moves every lecture folder, so anything writing into it by name locks it.
  const renameLocked = isCourseRenameLocked(status, course.name) || downloading
  const shiftHeld = useShiftHeld()

  const [renaming, setRenaming] = useState(false)
  const [pendingName, setPendingName] = useState<string | null>(null)
  const renameEdit = useInlineEdit(renaming ? course.name : null)
  const progress = trackProgress(lectureTrack(course))

  function startRenaming(e: React.SyntheticEvent) {
    e.preventDefault()
    setRenaming(true)
    renameEdit.setValue(course.name)
  }

  async function commitRename() {
    const name = renameEdit.value.trim()
    setRenaming(false)
    renameEdit.setValue('')
    // A run may have started while the input was open.
    if (!name || name === course.name || renameLocked) return
    try {
      await renameAndFollow({
        typed: name,
        rename: async () => {
          const effective = await renameCourse(course.name, name)
          onRenamed(course.name, effective)
          return effective
        },
        refresh: (effective) => refreshUntil((tree) => !courseNotFound(tree, effective)),
        // The database may sanitize the typed name, so the page follows the folder it answers with.
        follow: (effective) => {
          const target = renameFollowTarget(course.name, effective, {
            selected,
            overviewOpen,
            openAssignment,
            mergedOpen,
            mergedNewOpen,
            openMerged,
          })
          if (target?.type === 'lecture') {
            onSelect(effective, target.lecture, target.kind, { replace: true })
          } else if (target) navigate(target.to, { replace: true })
        },
        show: setPendingName,
      })
    } catch (e) {
      toastFailure(e)
    }
  }

  function tryRename(e: React.SyntheticEvent) {
    if (!renameLocked) startRenaming(e)
    else {
      toast(
        'info',
        t`Can't rename while something in this course is being processed, downloaded or generated`,
      )
    }
  }

  function startAdding(e: React.MouseEvent) {
    e.stopPropagation()
    add.start('lecture')
  }

  return (
    <div className="pane-sticky-head">
      <button className="pane-switch-btn" onClick={onSwitch}>
        <span className="course-switch-icon">
          <Icon icon="switch" />
        </span>
        <Trans>Switch course</Trans>
      </button>
      <div className="course-header">
        {renaming ? (
          <InlineEditInput
            edit={renameEdit}
            onCommit={commitRename}
            onCancel={() => {
              setRenaming(false)
              renameEdit.setValue('')
            }}
          />
        ) : (
          // Shift+click, or Enter / Space / F2 from the keyboard, renames: hidden gestures, so the title shows a pointer only while Shift is held and rename is available.
          <div
            className={`course-head-title course-head-title--plain${shiftHeld && !renameLocked ? ' course-head-title--shift' : ''}`}
            role="button"
            tabIndex={0}
            aria-description={t`Enter or F2 to rename, or Shift+click`}
            onClick={(e) => {
              if (e.shiftKey) tryRename(e)
            }}
            onKeyDown={(e) => {
              if (!isRenameKey(e)) return
              e.preventDefault() // Space must not scroll the pane, locked or not
              tryRename(e)
            }}
          >
            <span className="course-name" dir="auto">
              {pendingName ?? course.name}
            </span>
          </div>
        )}
        {!renaming && (
          <Tooltip content={t`Add lecture`} placement="inline-end">
            <button className="course-add-btn" onClick={startAdding} aria-label={t`Add lecture`}>
              +
            </button>
          </Tooltip>
        )}
      </div>
      {!renaming && progress.total > 0 && (
        <Tooltip
          content={renameLocked ? undefined : t`Lectures you marked done`}
          placement="inline-end"
        >
          <div className="course-head-sub">
            <Trans>
              {progress.done} of {progress.total} studied
            </Trans>
          </div>
        </Tooltip>
      )}
      {!renaming && <TreeProgress kind="lecture" done={progress.done} total={progress.total} />}
    </div>
  )
}
