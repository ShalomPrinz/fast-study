import { Trans, useLingui } from '@lingui/react/macro'
import { isDone, useMarks, type DoneMarks } from '@/services/done'
import type { LectureId } from '@/services/library'
import { CheckIcon } from './icons'

interface Props {
  marks: DoneMarks
  lecture: LectureId
}

// The computer's done mark: an empty circle, or a full one with a check. The Offline page's bare check is
// another thing, a summary saved on the phone.
export function DoneMark({ done }: { done: boolean }) {
  return <span className={`done-mark ${done ? 'done-mark--on' : ''}`}>{done && <CheckIcon />}</span>
}

// The mark alone, for a row or a title.
export default function DoneToggle({ marks, lecture }: Props) {
  const { t } = useLingui()
  const done = isDone(useMarks(marks), lecture)
  const { name } = lecture
  return (
    <button
      type="button"
      className="done-toggle"
      aria-pressed={done}
      aria-label={t`Done: ${name}`}
      onClick={() => marks.toggle(lecture)}
    >
      <DoneMark done={done} />
    </button>
  )
}

// The mark with its word, for the end of a summary.
export function DoneButton({ marks, lecture }: Props) {
  const done = isDone(useMarks(marks), lecture)
  return (
    <button
      type="button"
      className="button button--with-icon done-button"
      aria-pressed={done}
      onClick={() => marks.toggle(lecture)}
    >
      <DoneMark done={done} />
      <Trans>Done</Trans>
    </button>
  )
}
