import { useEffect, useState } from 'react'
import { listPhones, subscribePhones, type PairedPhone } from '@/services/phones'

/** The paired phones: read once on mount, then every push after a pair or revoke. `null` until the
 *  first answer. A push that lands before the read wins, since it is the newer list. */
export function usePhones(): PairedPhone[] | null {
  const [devices, setDevices] = useState<PairedPhone[] | null>(null)

  useEffect(() => {
    let live = true
    const unsubscribe = subscribePhones((next) => {
      if (live) setDevices(next)
    })
    listPhones()
      .then((first) => {
        if (live) setDevices((current) => current ?? first)
      })
      .catch(() => {
        if (live) setDevices((current) => current ?? [])
      })
    return () => {
      live = false
      unsubscribe()
    }
  }, [])

  return devices
}
