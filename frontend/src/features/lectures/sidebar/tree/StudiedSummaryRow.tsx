import Tooltip from '@/shared/components/Tooltip'
import { useLingui } from '@lingui/react/macro'
import { plural } from '@lingui/core/macro'
import type { RunKind } from '@/types'
import Icon from '@/shared/components/Icon'
import { useRunnerStatus } from '@/shared/contexts/RunnerStatusContext'
import { isLectureRenameLocked, isLectureRunning } from '@/features/lectures/rename/renameLock'
import type { FoldItem } from './foldTrack'
import { useCourseGroup } from './CourseGroupContext'
import '@/styles/spinner.css'
import '@/styles/sidebar-tree.css'

// One track's studied items folded into a row; clicking shows or hides them. Assignments never run, so
// only lectures and recitations can make the mark a spinner.
export default function StudiedSummaryRow({
  track,
  folded,
  timeline,
}: {
  track: RunKind
  folded: FoldItem[]
  timeline: string
}) {
  const { t } = useLingui()
  const { course, expanded, toggleExpanded } = useCourseGroup()
  const { status } = useRunnerStatus()
  const open = expanded.has(track)
  const count = folded.length
  const busy = folded.filter(
    (i) => i.kind !== 'assignment' && isLectureRenameLocked(status, course.name, i.name, i.kind),
  )
  const label = open
    ? t`Hide ${plural(count, { one: '# studied', other: '# studied' })}`
    : plural(count, { one: '# studied', other: '# studied' })
  const hint =
    busy.length === 0
      ? undefined
      : busy.length > 1
        ? t`${busy.length} studied items are being processed or waiting in line`
        : isLectureRunning(
              status,
              course.name,
              busy[0].name,
              busy[0].kind as 'lecture' | 'recitation',
            )
          ? t`${busy[0].name} is being processed`
          : t`${busy[0].name} is waiting in line`

  return (
    <li className={timeline}>
      <Tooltip content={hint} placement="inline-end">
        <button
          className="lecture-btn studied-summary"
          data-testid="studied-summary"
          data-track={track}
          aria-expanded={open}
          onClick={() => toggleExpanded(track)}
        >
          <span
            className={`lecture-mark ${busy.length ? 'lecture-mark--busy' : 'lecture-mark--done lecture-mark--stack'}`}
          >
            {busy.length ? <span className="spinner lecture-mark-spinner" /> : count}
          </span>
          <span className="lecture-name" dir="auto">
            {label}
          </span>
          <span className={`studied-chevron${open ? ' studied-chevron--open' : ''}`}>
            <Icon icon="chevron-down" />
          </span>
        </button>
      </Tooltip>
    </li>
  )
}
