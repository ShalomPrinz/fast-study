import { Trans, useLingui } from '@lingui/react/macro'
import { installUrl } from '@/services/phones'
import { failureOf } from '@/shared/utils/failure'
import ServiceError from '@/shared/components/ServiceError'
import Tooltip from '@/shared/components/Tooltip'
import QrCode from './QrCode'
import { countdownText } from './pairing'
import type { Pairing } from './usePairing'
import '@/styles/button.css'
import '@/styles/settings-form.css'
import './RemoteView.css'

// The page's one QR slot: the download-app QR by default, the pairing QR (live countdown) while a
// pairing is open.
export default function PairPhone({ pairing }: { pairing: Pairing }) {
  const { t } = useLingui()
  const { state, left, cancel } = pairing

  if (state.kind === 'open') {
    const time = countdownText(left ?? 0)
    return (
      <div className="phones-qr-column phones-pairing">
        <QrCode value={state.qr} label={t`Pairing QR code`} />
        <p className="settings-hint">
          <Trans>Scan this from inside the FastStudy app</Trans>
        </p>
        <span className="settings-status phones-countdown" role="timer">
          {t`Expires in ${time}`}
        </span>
        <button className="btn btn--ghost phones-pair-cancel" onClick={cancel}>
          <Trans>Cancel</Trans>
        </button>
      </div>
    )
  }

  return (
    <div className="phones-qr-column phones-install">
      <QrCode value={installUrl()} label={t`QR code to download the FastStudy app`} />
      <p className="settings-hint">
        <Trans>Scan with your Android phone to download the FastStudy app</Trans>
      </p>
    </div>
  )
}

// Pair a phone, under the phones list; hidden while a pairing is open (the QR slot has Cancel).
export function PairButton({ pairing }: { pairing: Pairing }) {
  const { state, blocked, start } = pairing
  if (state.kind === 'open') return null
  return (
    <div className="phones-pair-row">
      <Tooltip content={blocked}>
        <button
          className="btn btn--primary phones-pair"
          disabled={!!blocked}
          onClick={() => void start()}
        >
          <Trans>Pair a phone</Trans>
        </button>
      </Tooltip>
      {state.kind === 'failed' && (
        <div className="settings-status settings-status--danger phones-pair-error">
          <ServiceError failure={failureOf(state.error)} />
        </div>
      )}
    </div>
  )
}
