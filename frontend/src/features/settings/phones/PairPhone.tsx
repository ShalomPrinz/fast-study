import { useEffect, useRef, useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import { canPairPhones, cancelPairing, pairPhone, type PairedPhone } from '@/services/phones'
import { failureOf } from '@/shared/utils/failure'
import ServiceError from '@/shared/components/ServiceError'
import Tooltip from '@/shared/components/Tooltip'
import QrCode from './QrCode'
import { countdownText, hasNewPhone, secondsLeft } from './pairing'
import '@/styles/button.css'
import '@/styles/settings-form.css'
import './PhonesSection.css'

type PairState =
  | { kind: 'idle' }
  | { kind: 'starting' }
  // `known` is the phones paired when it opened (null before the first list), so a push with any other id means the scan landed.
  | { kind: 'open'; qr: string; expiresAt: number; known: string[] | null }
  | { kind: 'failed'; error: unknown }

// "Pair a phone": opens a pairing on the gateway and shows its QR with a live countdown, until a new
// phone appears in `devices`, the code expires, Cancel, or the section unmounts (the last three close it).
export default function PairPhone({ devices }: { devices: PairedPhone[] | null }) {
  const { t } = useLingui()
  const [state, setState] = useState<PairState>({ kind: 'idle' })
  const [now, setNow] = useState(() => Date.now())
  const mounted = useRef(true)
  const open = useRef(false)
  open.current = state.kind === 'open'
  const allowed = canPairPhones()

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (open.current) void cancelPairing()
    }
  }, [])

  // The pushed list, not the countdown, says the phone made it; the gateway closed the pairing itself.
  useEffect(() => {
    if (state.kind !== 'open' || !devices) return
    if (state.known === null) setState({ ...state, known: devices.map((d) => d.id) })
    else if (hasNewPhone(state.known, devices)) setState({ kind: 'idle' })
  }, [devices, state])

  useEffect(() => {
    if (state.kind !== 'open') return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [state.kind])

  const left = state.kind === 'open' ? secondsLeft(state.expiresAt, now) : null
  useEffect(() => {
    if (left !== 0) return
    setState({ kind: 'idle' })
    void cancelPairing()
  }, [left])

  async function start() {
    const known = devices ? devices.map((d) => d.id) : null
    setState({ kind: 'starting' })
    try {
      const pairing = await pairPhone()
      // Unmounted mid-call: nobody will scan it, so close it at once.
      if (!mounted.current) return void cancelPairing()
      setNow(Date.now())
      setState({ kind: 'open', qr: pairing.qr, expiresAt: pairing.expiresAt, known })
    } catch (error) {
      if (mounted.current) setState({ kind: 'failed', error })
    }
  }

  function cancel() {
    setState({ kind: 'idle' })
    void cancelPairing()
  }

  if (state.kind === 'open') {
    const time = countdownText(left ?? 0)
    return (
      <div className="settings-field phones-pairing">
        <QrCode value={state.qr} label={t`Pairing QR code`} />
        <p className="settings-hint">
          <Trans>Scan this from inside the FastStudy app</Trans>
        </p>
        <div className="phones-pairing-row">
          <span className="settings-status phones-countdown" role="timer">
            {t`Expires in ${time}`}
          </span>
          <button className="btn btn--ghost phones-pair-cancel" onClick={cancel}>
            <Trans>Cancel</Trans>
          </button>
        </div>
      </div>
    )
  }

  const blocked = !allowed
    ? t`This computer can't keep a phone's pairing safely, so phones can't be paired here.`
    : state.kind === 'starting'
      ? t`Starting the pairing…`
      : undefined

  return (
    <div className="settings-field">
      <div>
        <Tooltip content={blocked}>
          <button
            className="btn btn--primary phones-pair"
            disabled={!!blocked}
            onClick={() => void start()}
          >
            <Trans>Pair a phone</Trans>
          </button>
        </Tooltip>
      </div>
      {state.kind === 'failed' && (
        <div className="settings-status settings-status--danger phones-pair-error">
          <ServiceError failure={failureOf(state.error)} />
        </div>
      )}
    </div>
  )
}
