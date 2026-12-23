import { Trans } from '@lingui/react/macro'
import type { HandOver } from '@/services/handOver'

// Why a summary was not copied or shared, under the buttons that asked; nothing once it was.
export default function HandOverNotice({ outcome }: { outcome: HandOver | 'busy' | null }) {
  if (outcome === null || outcome === 'busy' || outcome === 'done') return null
  return (
    <p className="notice notice--danger" role="alert">
      {outcome === 'no_text' ? (
        <Trans>
          The summary's text isn't on this phone yet. Open this summary once while the computer is
          online.
        </Trans>
      ) : (
        <Trans>Something went wrong. Try again.</Trans>
      )}
    </p>
  )
}
