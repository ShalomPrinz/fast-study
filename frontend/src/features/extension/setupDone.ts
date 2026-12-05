export const SETUP_DONE_KEY = 'fastStudyExtensionSetupDone'

// Whether the user marked the guide done; no storage or any other value is "not done".
export function readSetupDone(): boolean {
  try {
    return localStorage.getItem(SETUP_DONE_KEY) === '1'
  } catch {
    return false
  }
}

export function saveSetupDone(done: boolean): void {
  try {
    if (done) localStorage.setItem(SETUP_DONE_KEY, '1')
    else localStorage.removeItem(SETUP_DONE_KEY)
  } catch {
    // Storage blocked: the mark just isn't remembered.
  }
}
