import { useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { RepairReason } from '@/services/connection'
import { GATEWAY_LOCAL_NETWORK_DENIED, GATEWAY_OFFLINE, GatewayError } from '@/services/gateway'
import { Companion, SCAN_CANCELLED } from '@/services/native'
import { pair, parsePairingQr, type Pairing } from '@/services/pairing'
import { createPinnedFetch } from '@/services/pinnedFetch'

// Codes this screen renders beside the gateway's own.
const NOT_FASTSTUDY = 'not_faststudy'
const SCAN_FAILED = 'scan_failed'

interface Props {
  // Why the previous pairing ended, when it did.
  notice?: RepairReason
  onPaired(pairing: Pairing): void
}

export default function PairScreen({ notice, onPaired }: Props) {
  const { t } = useLingui()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function scan() {
    setError(null)
    let text: string
    try {
      text = (await Companion.scanQr()).value
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code
      if (code !== SCAN_CANCELLED) setError(SCAN_FAILED)
      return
    }
    const qr = parsePairingQr(text)
    if (!qr) return setError(NOT_FASTSTUDY)
    setBusy(true)
    try {
      const { name } = await Companion.deviceName()
      onPaired(await pair(qr, name, createPinnedFetch))
    } catch (err) {
      setError(err instanceof GatewayError ? err.code : 'unknown')
    } finally {
      setBusy(false)
    }
  }

  function errorText(code: string): string {
    switch (code) {
      case NOT_FASTSTUDY:
        return t`This is not a FastStudy pairing code.`
      case SCAN_FAILED:
        return t`We couldn't open the code scanner.`
      case 'gateway_pairing_closed':
        return t`This pairing code expired or was already used. Open a new pairing code on the computer.`
      case 'gateway_pairing_code_invalid':
        return t`The pairing code was not accepted. Open a new pairing code on the computer and scan it again.`
      case GATEWAY_LOCAL_NETWORK_DENIED:
        return t`FastStudy needs nearby devices (local network) access to reach your computer. Allow it, or turn it on in the app settings.`
      case GATEWAY_OFFLINE:
        return t`We couldn't reach the computer. Make sure the phone and the computer are on the same Wi-Fi and FastStudy is open.`
      default:
        return t`Pairing failed. Try again.`
    }
  }

  return (
    <section className="screen screen--pair">
      {notice && (
        <p className="notice notice--danger" role="alert">
          {notice === 'revoked'
            ? t`This phone was removed on the computer. Pair it again.`
            : t`The computer's security key changed. Pair again.`}
        </p>
      )}
      <h2 className="screen__title">
        <Trans>Pair this phone</Trans>
      </h2>
      <p className="screen__lead">
        <Trans>
          On your computer, open FastStudy, go to Remote access in the side menu, click Pair a
          phone, then scan the code.
        </Trans>
      </p>
      <button
        type="button"
        className="button button--primary"
        onClick={scan}
        disabled={busy}
        title={busy ? t`Pairing is in progress` : undefined}
      >
        {busy ? t`Pairing…` : t`Scan pairing code`}
      </button>
      {error && (
        <p className="notice notice--danger" role="alert">
          {errorText(error)}
        </p>
      )}
      {error === GATEWAY_LOCAL_NETWORK_DENIED && (
        <button type="button" className="button" onClick={() => void Companion.openAppSettings()}>
          <Trans>Open app settings</Trans>
        </button>
      )}
    </section>
  )
}
