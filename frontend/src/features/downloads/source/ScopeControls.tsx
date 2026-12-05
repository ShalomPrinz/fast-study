import { useLingui } from '@lingui/react/macro'
import type { Media } from '@/services/autoDownloader'
import type { Scope } from './scope'
import '@/styles/segmented.css'
import './ScopeControls.css'

export interface Chip {
  media: Media
  count: number
  on: boolean
}

interface Props {
  scope: Scope
  onScope: (scope: Scope) => void
  // Items in each scope, shown on its segment.
  counts: Record<Scope, number>
  chips: Chip[]
  onToggle: (media: Media) => void
  query: string
  onQuery: (query: string) => void
}

// The panel's one filter row, identical in New and All: the scope switch with counts, a media chip per
// non-empty type (multi-select), and a name filter.
export default function ScopeControls({
  scope,
  onScope,
  counts,
  chips,
  onToggle,
  query,
  onQuery,
}: Props) {
  const { t } = useLingui()
  const options: [Scope, string][] = [
    ['new', t`New`],
    ['all', t`All`],
  ]
  const labels: Record<Media, string> = {
    video: t`Videos`,
    material: t`Materials`,
    assignment: t`Assignments`,
    unknown: t`Unknown`,
  }
  return (
    <div className="downloads-controls">
      <div className="mode-toggle mode-toggle--light downloads-scope-switch">
        {options.map(([value, label]) => (
          <button
            key={value}
            className={scope === value ? 'mode-toggle-btn active' : 'mode-toggle-btn'}
            aria-pressed={scope === value}
            onClick={() => onScope(value)}
          >
            {label}
            <span className="mode-toggle-count">{counts[value]}</span>
          </button>
        ))}
      </div>
      {chips.length > 0 && <span className="downloads-controls-divider" aria-hidden="true" />}
      {chips.map(({ media, count, on }) => (
        <button
          key={media}
          className={on ? 'downloads-chip downloads-chip--on' : 'downloads-chip'}
          aria-pressed={on}
          onClick={() => onToggle(media)}
        >
          {labels[media]}
          <span className="downloads-chip-count">{count}</span>
        </button>
      ))}
      <input
        type="search"
        className="downloads-name-filter"
        dir="auto"
        value={query}
        onChange={(e) => onQuery(e.target.value)}
        placeholder={t`Filter by name`}
        aria-label={t`Filter by name`}
      />
    </div>
  )
}
