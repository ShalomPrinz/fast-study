import { useLingui } from '@lingui/react/macro'
import { arrowsShown, type Step } from '@/shared/utils/rowOrder'
import '@/styles/button.css'
import '@/styles/row-btn.css'

// A row's ▲ and ▼ in an ordered list; `useRowMove` does the moving. `name` prefixes their class names.
export default function MoveButtons({
  name,
  index,
  count,
  onMove,
}: {
  name: string
  index: number
  count: number
  onMove: (step: Step) => void
}) {
  const { t } = useLingui()
  const shown = arrowsShown(index, count)
  return (
    <>
      <button
        type="button"
        className={`btn row-btn ${name}-up`}
        aria-label={t`Move up`}
        data-move="up"
        data-slot-empty={shown.up ? undefined : ''}
        onClick={() => onMove(-1)}
      >
        ▲
      </button>
      <button
        type="button"
        className={`btn row-btn ${name}-down`}
        aria-label={t`Move down`}
        data-move="down"
        data-slot-empty={shown.down ? undefined : ''}
        onClick={() => onMove(1)}
      >
        ▼
      </button>
    </>
  )
}
