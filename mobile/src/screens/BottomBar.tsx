import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import { HomeIcon, LecturesIcon, OfflineIcon, SettingsIcon, StatusIcon } from './icons'

// The online screen's tabs, in order: a new one is an entry here and the screen App.tsx shows for it.
const TABS = [
  { id: 'home', label: msg`Home`, Icon: HomeIcon },
  { id: 'status', label: msg`Status`, Icon: StatusIcon },
  { id: 'lectures', label: msg`Lectures`, Icon: LecturesIcon },
  { id: 'offline', label: msg`Offline`, Icon: OfflineIcon },
  { id: 'settings', label: msg`Settings`, Icon: SettingsIcon },
] as const

export type Tab = (typeof TABS)[number]['id']

interface Props {
  current: Tab
  // The current tab's own tap comes here too.
  onSelect(tab: Tab): void
}

export default function BottomBar({ current, onSelect }: Props) {
  const { t } = useLingui()
  return (
    <>
      {/* The bar is fixed, so this holds its room at the page's end. */}
      <div className="bottombar__space" />
      <nav className="bottombar" aria-label={t`Main`}>
        {TABS.map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            className="bottombar__tab"
            aria-current={id === current ? 'page' : undefined}
            onClick={() => onSelect(id)}
          >
            <span className="bottombar__pill">
              <Icon />
            </span>
            {t(label)}
          </button>
        ))}
      </nav>
    </>
  )
}
