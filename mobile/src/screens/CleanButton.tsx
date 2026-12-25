import { Trans } from '@lingui/react/macro'
import { TrashIcon } from './icons'

// Opens the Clean screen.
export default function CleanButton({ locked, onClick }: { locked?: string; onClick(): void }) {
  return (
    <button
      type="button"
      className="button button--with-icon clean-open"
      disabled={locked !== undefined}
      title={locked}
      onClick={onClick}
    >
      <TrashIcon />
      <Trans>Clean</Trans>
    </button>
  )
}
