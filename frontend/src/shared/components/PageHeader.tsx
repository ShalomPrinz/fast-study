import type { ReactNode } from 'react'
import './PageHeader.css'

interface Props {
  // Breadcrumb line above the title — the course a lecture belongs to, and the like.
  eyebrow?: ReactNode
  title: ReactNode
  // Inline facts about what the page shows; the caller separates them with `<PageHeaderDot />`.
  meta?: ReactNode
  actions?: ReactNode
  // A second action row under the title line, clear of the title column, which has no width floor.
  secondaryActions?: ReactNode
  // A thin indeterminate bar on the header's bottom edge, for a load the page is waiting on.
  loading?: boolean
  // One title row of fixed height: the title, then `lead` beside it, then `actions` at the end; no
  // eyebrow or meta. `secondaryActions` stays a row under it.
  compact?: boolean
  lead?: ReactNode
  // Compact only: `secondaryActions` is a tab row that sits on the header's bottom border.
  tabbed?: boolean
}

// The band every view opens with: breadcrumb, title, metadata row, and a right-aligned action group.
export default function PageHeader({
  eyebrow,
  title,
  meta,
  actions,
  secondaryActions,
  loading,
  compact,
  lead,
  tabbed,
}: Props) {
  if (compact)
    return (
      <header className={`page-header page-header--compact${tabbed ? ' page-header--tabbed' : ''}`}>
        <div className="page-header-bar">
          <h1 className="page-header-title" dir="auto">
            {title}
          </h1>
          {lead}
          {actions && <div className="page-header-actions">{actions}</div>}
        </div>
        {secondaryActions && <div className="page-header-secondary">{secondaryActions}</div>}
        {loading && <div className="page-header-loadbar" aria-hidden="true" />}
      </header>
    )
  return (
    <header className="page-header">
      {eyebrow && (
        <p className="page-header-eyebrow" dir="auto">
          {eyebrow}
        </p>
      )}
      <div className="page-header-main">
        <div className="page-header-text">
          <h1 className="page-header-title" dir="auto">
            {title}
          </h1>
          {meta && <div className="page-header-meta">{meta}</div>}
        </div>
        {actions && <div className="page-header-actions">{actions}</div>}
      </div>
      {secondaryActions && <div className="page-header-secondary">{secondaryActions}</div>}
      {loading && <div className="page-header-loadbar" aria-hidden="true" />}
    </header>
  )
}

// Separator between two metadata facts, so callers never hand-punctuate the row.
export function PageHeaderDot() {
  return <span aria-hidden="true">·</span>
}
