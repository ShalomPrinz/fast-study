import { useLingui } from '@lingui/react/macro'
import { DOWNLOADS_TABS } from './downloadsTab'
import type { DownloadsTab } from './downloadsTab'
import '@/styles/segmented.css'

interface Props {
  // Null while the default is still settling: no segment is selected.
  tab: DownloadsTab | null
  onSelect: (tab: DownloadsTab) => void
  // Content-width rather than the row's full width.
  compact?: boolean
}

// The page's tab row, worn as the light segmented switch; it sits in the header, its body below.
export default function DownloadsTabs({ tab, onSelect, compact }: Props) {
  const { t } = useLingui()
  const labels: Record<DownloadsTab, string> = {
    university: t`University`,
    extension: t`Extension`,
    manual: t`Manual`,
  }
  return (
    <div
      className={`mode-toggle mode-toggle--light downloads-tabs${compact ? ' downloads-tabs--compact' : ''}`}
      role="tablist"
    >
      {DOWNLOADS_TABS.map((id) => (
        <button
          key={id}
          role="tab"
          data-testid="downloads-tab"
          data-tab={id}
          aria-selected={tab === id}
          className={`mode-toggle-btn${tab === id ? ' active' : ''}`}
          onClick={() => onSelect(id)}
        >
          {labels[id]}
        </button>
      ))}
    </div>
  )
}
