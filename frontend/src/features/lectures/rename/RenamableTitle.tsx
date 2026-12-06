import { useLingui } from '@lingui/react/macro'
import type { Kind } from '@/types'
import Icon from '@/shared/components/Icon'
import Tooltip from '@/shared/components/Tooltip'
import { useLectureRename } from './useLectureRename'
import { useAssignmentRename } from './useAssignmentRename'
import InlineEditInput from '@/features/lectures/inline-edit/InlineEditInput'
import './RenamableTitle.css'

type TitleRename = Pick<
  ReturnType<typeof useLectureRename>,
  'renaming' | 'edit' | 'locked' | 'pendingName' | 'actions'
>

// The lecture page's title: a click or the pencil beside it swaps it for an input, like the sidebar's rename.
export default function RenamableTitle({
  course,
  lecture,
  kind,
}: {
  course: string
  lecture: string
  kind: Kind
}) {
  const { t } = useLingui()
  const rename = useLectureRename(course, lecture, kind, true)
  return (
    <TitleView
      rename={rename}
      name={lecture}
      lockedTip={t`Can't rename while it's being processed or waiting in line`}
    />
  )
}

// The assignment page's title, renamed the same way.
export function RenamableAssignmentTitle({
  course,
  assignment,
}: {
  course: string
  assignment: string
}) {
  const { t } = useLingui()
  const rename = useAssignmentRename(course, assignment, true)
  return (
    <TitleView
      rename={rename}
      name={assignment}
      lockedTip={t`Can't rename while it's being processed, waiting in line or downloading`}
    />
  )
}

function TitleView({
  rename,
  name,
  lockedTip,
}: {
  rename: TitleRename
  name: string
  lockedTip: string
}) {
  const { t } = useLingui()

  if (rename.renaming) {
    return (
      <span className="renamable-title-edit">
        <InlineEditInput
          edit={rename.edit}
          onCommit={rename.actions.commit}
          onCancel={rename.actions.cancel}
          className="renamable-title-input"
        />
        {/* mousedown's default would blur the input first, and a blur cancels. */}
        <button
          type="button"
          className="btn btn--primary renamable-title-approve"
          onMouseDown={(e) => e.preventDefault()}
          onClick={rename.actions.commit}
        >
          {t`Approve`}
        </button>
      </span>
    )
  }

  return (
    <Tooltip content={rename.locked ? lockedTip : undefined}>
      <span className="renamable-title">
        <span
          className="renamable-title-text"
          onClick={rename.actions.start}
          aria-disabled={rename.locked}
        >
          {rename.pendingName ?? name}
        </span>
        <button
          type="button"
          className="renamable-title-pencil"
          aria-label={t`Rename`}
          aria-disabled={rename.locked}
          onClick={rename.actions.start}
        >
          <Icon icon="edit" />
        </button>
      </span>
    </Tooltip>
  )
}
