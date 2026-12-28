import { Companion } from './native'

// Whether the phone has a network the desktop can be on; it rejects where there is no plugin (a browser).
export const hasLan = () => Companion.hasLan().then(({ lan }) => lan)

// Calls back whenever the phone's network changes; returns how to stop.
export function onNetworkChanged(listener: () => void): () => void {
  const handle = Companion.addListener('networkChanged', listener)
  handle.catch(() => {})
  return () => void handle.then((h) => h.remove()).catch(() => {})
}
