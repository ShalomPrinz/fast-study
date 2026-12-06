export type SetupState = 'checking' | 'needed' | 'connected'

// The extension has called the server (`seen`) means it is set up; null is the read still in flight.
export function setupState(seen: boolean | null): SetupState {
  if (seen === null) return 'checking'
  return seen ? 'connected' : 'needed'
}

// Open while setup is needed; once connected only on the user's Show guide; never while checking, so no flash.
export function guideOpen(state: SetupState, unfolded: boolean): boolean {
  return state === 'needed' || (state === 'connected' && unfolded)
}
