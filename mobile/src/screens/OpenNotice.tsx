import { Trans } from '@lingui/react/macro'
import type { OpenOutcome } from '@/services/openPdf'

// Why "Open in another app" did not open, under the button that asked; nothing once it opened.
export default function OpenNotice({ outcome }: { outcome: OpenOutcome | 'busy' | null }) {
  if (outcome !== 'no_app' && outcome !== 'failed') return null
  return (
    <p className="notice notice--danger" role="alert">
      {outcome === 'no_app' ? (
        <Trans>No app on this phone opens PDFs</Trans>
      ) : (
        <Trans>Couldn't open the PDF in another app</Trans>
      )}
    </p>
  )
}
