import { useRef, useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { Kind } from '@/types'
import { setAssignmentDone, setLectureDone } from '@/services/database'
import { toastFailure } from '@/shared/utils/failure'
import { useCourseTreeContext } from '@/shared/contexts/CourseTreeContext'
import Icon from '@/shared/components/Icon'
import Tooltip from '@/shared/components/Tooltip'
import '@/styles/button.css'

// The lecture or assignment page's study toggle: marks it done, and once done offers to revert it. It needs no
// summary or pipeline state, so it is always enabled.
export default function StudyDoneButton({
  course,
  lecture,
  kind,
  done,
}: {
  course: string
  // The lecture, recitation or assignment name.
  lecture: string
  kind: Kind | 'assignment'
  done: boolean
}) {
  const { t } = useLingui()
  const { refreshCourses } = useCourseTreeContext()
  // The clicked value shows at once; null defers to the tree's `done`, which reconciles it after the request.
  const [optimistic, setOptimistic] = useState<boolean | null>(null)
  const shown = optimistic ?? done
  const latest = useRef(0)
  // Requests run one after another so a quick second click cannot overtake the first on the wire.
  const queue = useRef<Promise<void>>(Promise.resolve())

  function toggle() {
    const target = !shown
    const id = ++latest.current
    setOptimistic(target)
    queue.current = queue.current.then(async () => {
      try {
        await (kind === 'assignment'
          ? setAssignmentDone(course, lecture, target)
          : setLectureDone(course, lecture, target, kind))
      } catch (e) {
        toastFailure(e)
        // A newer click owns the display; only the last one reverts, after the tree catches up with any
        // earlier click that did land (its own refresh was skipped as not latest).
        if (id === latest.current) {
          await refreshCourses()
          if (id === latest.current) setOptimistic(null)
        }
        return
      }
      if (id !== latest.current) return
      await refreshCourses()
      if (id === latest.current) setOptimistic(null)
    })
  }

  const revertHint =
    kind === 'assignment'
      ? t`Click to mark this assignment as not done`
      : kind === 'recitation'
        ? t`Click to mark this recitation as not done`
        : t`Click to mark this lecture as not done`

  return (
    <Tooltip content={shown ? revertHint : undefined}>
      <button
        className={`btn ${shown ? 'btn--success' : 'btn--info'}`}
        onClick={toggle}
        aria-pressed={shown}
      >
        {shown && <Icon icon="check" />}
        <Trans>Done</Trans>
      </button>
    </Tooltip>
  )
}
