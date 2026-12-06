import { useNavigate } from 'react-router-dom'
import { useLingui } from '@lingui/react/macro'
import Tooltip from '@/shared/components/Tooltip'
import Icon from '@/shared/components/Icon'
import InlineEditInput from '@/features/lectures/inline-edit/InlineEditInput'
import { useAssignmentRename } from '@/features/lectures/rename/useAssignmentRename'
import { assignmentRoute } from '@/shared/utils/url'
import { useCourseGroup } from './CourseGroupContext'
import '@/styles/sidebar-tree.css'

// One Assignments row: a click opens it, Shift+click renames it inline (locked while it is busy).
export default function AssignmentItem({
  name,
  done,
  mark,
  timeline,
  open,
}: {
  name: string
  done: boolean
  mark: 'current' | 'todo'
  timeline: string
  open: boolean
}) {
  const { t } = useLingui()
  const { course } = useCourseGroup()
  const navigate = useNavigate()
  const rename = useAssignmentRename(course.name, name, open)

  if (rename.renaming) {
    return (
      <li className={timeline}>
        <InlineEditInput
          edit={rename.edit}
          onCommit={rename.actions.commit}
          onCancel={rename.actions.cancel}
        />
      </li>
    )
  }

  return (
    <li className={timeline}>
      <Tooltip
        content={
          rename.locked
            ? t`Can't rename while it's being processed, waiting in line or downloading`
            : undefined
        }
        placement="inline-end"
      >
        <button
          className={`lecture-btn${open ? ' selected' : ''}`}
          data-testid="assignment"
          data-course={course.name}
          data-assignment={name}
          onClick={(e) => {
            if (e.shiftKey) {
              e.preventDefault()
              rename.actions.start()
            } else navigate(assignmentRoute(course.name, name))
          }}
        >
          <span className={`lecture-mark lecture-mark--${done ? 'done' : mark}`}>
            {done ? <Icon icon="check" /> : null}
          </span>
          <span className="lecture-name" dir="auto">
            {rename.pendingName ?? name}
          </span>
        </button>
      </Tooltip>
    </li>
  )
}
