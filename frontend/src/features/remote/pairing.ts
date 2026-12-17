import type { PairedPhone } from '@/services/phones'

// The pairing view's decisions, kept pure so they are tested apart from the section.

/** Whole seconds until `expiresAt`, rounded up and never below zero; zero means expired. */
export function secondsLeft(expiresAt: number, now: number): number {
  return Math.max(0, Math.ceil((expiresAt - now) / 1000))
}

/** `m:ss`, the countdown's text; digits only, so it reads the same in both locales. */
export function countdownText(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** Whether a pushed list holds a phone that was not paired when the pairing opened: the scan landed. */
export function hasNewPhone(known: readonly string[], devices: readonly PairedPhone[]): boolean {
  return devices.some((d) => !known.includes(d.id))
}

/** Newest pairing first, so a phone just paired tops the list. */
export function sortPhones(devices: readonly PairedPhone[]): PairedPhone[] {
  return [...devices].sort((a, b) => b.pairedAt - a.pairedAt)
}
