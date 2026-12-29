import type { ReactNode } from 'react'
import { Trans } from '@lingui/react/macro'
import '@/styles/button.css'
import '@/styles/chip.css'
import './CardHead.css'

export function ChangedChip() {
  return (
    <span className="chip chip--accent customize-changed">
      <Trans>Set for this course</Trans>
    </span>
  )
}

// A settings card's title and, once the course has a value of its own there, the way back to the general one.
export default function CardHead({
  id,
  title,
  back,
}: {
  id: string
  title: ReactNode
  back?: { label: string; onClick: () => void } | null | false
}) {
  return (
    <div className="card-head">
      <h2 className="card-head-title" id={id}>
        {title}
      </h2>
      {back && (
        <>
          <ChangedChip />
          <button type="button" className="customize-link customize-back" onClick={back.onClick}>
            {back.label}
          </button>
        </>
      )}
    </div>
  )
}
