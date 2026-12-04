// Takes the start guard for a route key; false when a start for that same lecture is still in flight.
export function claimStart(held: Set<string>, key: string): boolean {
  if (held.has(key)) return false
  held.add(key)
  return true
}
