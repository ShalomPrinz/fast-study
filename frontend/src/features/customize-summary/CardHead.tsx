import type { ReactNode } from 'react'
import '@/styles/settings-form.css'
import './CardHead.css'

// A card's title and, where its choices need one, a line of explanation.
export default function CardHead({
  id,
  title,
  hint,
}: {
  id: string
  title: ReactNode
  hint?: ReactNode
}) {
  return (
    <div className="card-head">
      <h2 className="card-head-title" id={id}>
        {title}
      </h2>
      {hint && <p className="settings-hint">{hint}</p>}
    </div>
  )
}
