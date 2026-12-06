import { Trans, useLingui } from '@lingui/react/macro'
import Icon from '@/shared/components/Icon'
import type { IconName } from '@/shared/components/Icon'
import Tooltip from '@/shared/components/Tooltip'
import { useExtensionSeen } from '@/shared/hooks/useExtensionSeen'
import { setupState } from '@/features/extension/setupState'
import '@/styles/chip.css'
import { DOWNLOADS_TABS } from './downloadsTab'
import type { DownloadsTab } from './downloadsTab'

interface Props {
  // Null while the default is still settling: no tab is selected.
  tab: DownloadsTab | null
  onSelect: (tab: DownloadsTab) => void
}

const ICONS: Record<DownloadsTab, IconName> = {
  university: 'graduation-cap',
  extension: 'browser',
  manual: 'link',
}

// The page's tab row, worn as underlined tabs that sit on the header's bottom border.
export default function DownloadsTabs({ tab, onSelect }: Props) {
  const { t } = useLingui()
  const needsSetup = setupState(useExtensionSeen()) === 'needed'
  const labels: Record<DownloadsTab, string> = {
    university: t`University site`,
    extension: t`Browser extension`,
    manual: t`Link or file`,
  }
  const hints: Record<DownloadsTab, string> = {
    university: t`New recordings from your courses`,
    extension: t`Grab a video while you watch it`,
    manual: t`Paste a video link or add a file from your computer`,
  }
  return (
    <div className="downloads-tabs" role="tablist">
      {DOWNLOADS_TABS.map((id) => (
        <Tooltip key={id} content={hints[id]}>
          <button
            role="tab"
            data-testid="downloads-tab"
            data-tab={id}
            aria-selected={tab === id}
            className={`downloads-tab${tab === id ? ' active' : ''}`}
            onClick={() => onSelect(id)}
          >
            <Icon icon={ICONS[id]} />
            {labels[id]}
            {id === 'extension' && needsSetup && (
              <span className="chip chip--warn downloads-tab-badge">
                <Trans>Set up</Trans>
              </span>
            )}
          </button>
        </Tooltip>
      ))}
    </div>
  )
}
