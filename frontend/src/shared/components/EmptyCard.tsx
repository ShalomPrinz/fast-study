import type { ReactNode } from 'react'
import Icon, { type IconName } from '@/shared/components/Icon'
import '@/styles/panel.css'

// The centered nothing-to-show card; `error` marks it with the danger palette, title unchanged.
export default function EmptyCard({
  icon,
  error = false,
  action,
  compact = false,
  children,
}: {
  icon: IconName
  error?: boolean
  // A button under the title (retry, home).
  action?: ReactNode
  // Smaller icon and padding, for a sidebar, modal or popover list.
  compact?: boolean
  children: ReactNode
}) {
  return (
    <div
      className={['empty-state', error && 'empty-state--error', compact && 'empty-state--compact']
        .filter(Boolean)
        .join(' ')}
    >
      <span className="empty-state-icon">
        <Icon icon={icon} />
      </span>
      <p className="empty-state-title">{children}</p>
      {action && <div className="empty-state-action">{action}</div>}
    </div>
  )
}
