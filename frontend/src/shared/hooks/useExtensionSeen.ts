import { useSyncExternalStore } from 'react'
import { fetchExtensionSeen, subscribeExtensionSeen } from '@/services/downloadServer'

// Whether the extension has called the downloader server: null until the first answer. One shared
// stream for every reader, opened by the first and closed by the last.
let seen: boolean | null = null
let close: (() => void) | null = null
const listeners = new Set<() => void>()

// The server's flag only goes unseen -> seen, so a late `false` read never undoes a `true`.
export function mergeSeen(current: boolean | null, next: boolean): boolean {
  return current === true || next
}

function set(next: boolean) {
  const merged = mergeSeen(seen, next)
  if (seen === merged) return
  seen = merged
  for (const l of listeners) l()
}

function reread() {
  // A down server settles as not seen, so the guide shows rather than waiting forever.
  fetchExtensionSeen().then(set, () => seen === null && set(false))
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (!close) {
    close = subscribeExtensionSeen(() => set(true), reread)
    reread()
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && close) {
      close()
      close = null
    }
  }
}

export function useExtensionSeen(): boolean | null {
  return useSyncExternalStore(subscribe, () => seen)
}
