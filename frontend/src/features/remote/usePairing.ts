import { useEffect, useRef, useState } from 'react'
import { useLingui } from '@lingui/react/macro'
import { canPairPhones, cancelPairing, pairPhone, type PairedPhone } from '@/services/phones'
import { hasNewPhone, secondsLeft } from './pairing'

export type PairState =
  | { kind: 'idle' }
  | { kind: 'starting' }
  // `known` is the phones paired when it opened (null before the first list), so a push with any other id means the scan landed.
  | { kind: 'open'; qr: string; expiresAt: number; known: string[] | null }
  | { kind: 'failed'; error: unknown }

export type Pairing = ReturnType<typeof usePairing>

// The pairing session shared by the QR slot and the Pair button: open until a new phone appears in
// `devices`, the code expires, Cancel, or unmount. `blocked` is why Pair is disabled, if it is.
export function usePairing(devices: PairedPhone[] | null) {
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

  const blocked = !allowed
    ? t`This computer can't keep a phone's pairing safely, so phones can't be paired here.`
    : state.kind === 'starting'
      ? t`Starting the pairing…`
      : undefined

  return { state, left, blocked, start, cancel }
}
