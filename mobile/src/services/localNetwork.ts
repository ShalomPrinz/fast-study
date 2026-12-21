import { LOCAL_NETWORK_DENIED } from './gateway'
import { Companion } from './native'

// Android 17+ needs the local-network permission for LAN addresses (granted at once below 17); callers
// share one prompt, and the check reruns per call so a revoked permission is asked for again.

export function createLocalNetworkCheck(
  ensure: () => Promise<{ granted: boolean }>,
): () => Promise<void> {
  let inFlight: Promise<boolean> | null = null
  return async () => {
    inFlight ??= ensure()
      .then(({ granted }) => granted)
      .finally(() => (inFlight = null))
    if (!(await inFlight)) {
      throw Object.assign(new TypeError('Local network permission refused'), {
        code: LOCAL_NETWORK_DENIED,
      })
    }
  }
}

export const ensureLocalNetwork = createLocalNetworkCheck(() => Companion.ensureLocalNetwork())
