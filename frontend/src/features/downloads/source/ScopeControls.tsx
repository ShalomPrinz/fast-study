import { useLingui } from '@lingui/react/macro'
import Tooltip from '@/shared/components/Tooltip'
import { useAutoRun } from '@/shared/contexts/SettingsContext'
import type { Media } from '@/services/autoDownloader'
import { mediaNote } from '../media-note/noteKind'
import type { MediaNote } from '../media-note/noteKind'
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
  const autoRun = useAutoRun()
  const options: [Scope, string][] = [
    ['new', t`New`],
    ['all', t`All`],
  ]
  const labels: Record<Media, string> = {
    video: t`Videos`,
    audio: t`Audio`,
    material: t`Materials`,
    assignment: t`Assignments`,
    unknown: t`Unknown`,
  }
  // One sentence per MediaNote kind; the video side follows AUTO_RUN like the full note under each heading.
  const summaries: Record<MediaNote, string> = {
    'video-full': t`Lecture recordings — downloading one starts its summary`,
    'video-audio': t`Lecture recordings — downloading one extracts its audio`,
    'video-off': t`Lecture recordings — downloading one starts nothing else`,
    audio: t`Lecture audio recordings — a lecture's source, like a video`,
    material: t`Files to attach to a lecture or recitation — they wait for its recording or summary`,
    assignment: t`The course's assignments — each can take several files`,
    unknown: t`Files the site doesn't describe — only videos and audio can be downloaded; whether one is either shows once it's probed`,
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
        <Tooltip key={media} content={summaries[mediaNote(media, autoRun)]}>
          <button
            className={on ? 'downloads-chip downloads-chip--on' : 'downloads-chip'}
            aria-pressed={on}
            onClick={() => onToggle(media)}
          >
            {labels[media]}
            <span className="downloads-chip-count">{count}</span>
          </button>
        </Tooltip>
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
