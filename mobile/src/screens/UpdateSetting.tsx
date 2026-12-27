import { Trans } from '@lingui/react/macro'
import type { UpdateState } from '@/services/update'
import { ForwardIcon, OfflineIcon } from './icons'

interface Props {
  state: UpdateState
  onOpen(): void
}

// The app's update as a row of the Settings page: whether a new version is ready, and the way to its sheet.
export default function UpdateSetting({ state, onOpen }: Props) {
  const current = state.kind === 'current'
  return (
    <button type="button" className="settings__row update-row" onClick={onOpen}>
      <span className="update-row__icon">
        <OfflineIcon />
      </span>
      <span className="update-row__text">
        <span>
          <Trans>App update</Trans>
        </span>
        <span className={`update-row__state ${current ? '' : 'update-row__state--new'}`}>
          {current ? <Trans>Up to date</Trans> : <Trans>A new version is ready</Trans>}
        </span>
      </span>
      <span className="update-row__forward">
        <ForwardIcon />
      </span>
    </button>
  )
}
