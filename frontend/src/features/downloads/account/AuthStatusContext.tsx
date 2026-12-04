import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { AuthStatus } from '@/features/downloads/services/autoDownloader'
import { fetchAuthStatus, subscribeAuth } from '@/features/downloads/services/autoDownloader'
import { MoodleLockProvider } from '@/features/downloads/moodle-lock/MoodleLockContext'
import { createSiteCaptchaSolves } from '@/features/downloads/captcha/siteCaptcha'
import type { SiteCaptchaSolve } from '@/features/downloads/captcha/siteCaptcha'
import { siteSolveToasts } from './accountView'

interface AuthStatusValue {
  // null means "unknown", never "disconnected": nothing has landed yet, or the one-shot read failed.
  status: AuthStatus | null
  // The first answer has landed: a pushed frame, or a one-shot read that finished or failed.
  settled: boolean
  refresh: () => Promise<void>
}

const AuthStatusContext = createContext<AuthStatusValue | null>(null)
// Registers a mounted account panel for its lifetime; returns the unregister.
const AccountPanelContext = createContext<(() => () => void) | null>(null)

// The account state every chip and gate reads: the pushed frames plus `refresh`'s one-shot read for no site.
// `onSiteCaptchaSolved` fires per solve this tab saw, unless a mounted account panel says so (`siteSolveToasts`).
export function AuthStatusProvider({
  children,
  onSiteCaptchaSolved,
}: {
  children: ReactNode
  onSiteCaptchaSolved?: (solve: SiteCaptchaSolve) => void
}) {
  const [pushed, setPushed] = useState<AuthStatus | null>(null)
  const [probed, setProbed] = useState<AuthStatus | null>(null)
  const [probeDone, setProbeDone] = useState(false)
  const onSolved = useRef(onSiteCaptchaSolved)
  onSolved.current = onSiteCaptchaSolved
  const accountPanels = useRef(0)
  const registerAccountPanel = useCallback(() => {
    accountPanels.current += 1
    return () => {
      accountPanels.current -= 1
    }
  }, [])

  const refresh = useCallback(async () => {
    try {
      setProbed(await fetchAuthStatus())
    } catch {
      // Connection errors are toasted centrally.
      setProbed(null)
    }
    setProbeDone(true)
  }, [])

  useEffect(() => {
    const solves = createSiteCaptchaSolves()
    let lost = false
    return subscribeAuth(
      (frame) => {
        const solve = solves.frame(frame)
        if (solve && siteSolveToasts(frame, accountPanels.current > 0)) onSolved.current?.(solve)
        setPushed(frame)
      },
      () => {
        solves.reseed()
        // The stream cannot say `unconfigured`, so a reconnect re-reads it.
        if (lost) void refresh()
        lost = false
      },
      // A dead stream makes the last frame and the one-shot read stale; both are refilled on reconnect.
      () => {
        lost = true
        setPushed(null)
        setProbed(null)
      },
    )
  }, [refresh])

  const status = useMemo(() => {
    if (!pushed) return probed
    return probed?.unconfigured && pushed.phase === 'idle'
      ? { ...pushed, unconfigured: true }
      : pushed
  }, [pushed, probed])

  const settled = pushed !== null || probeDone
  const value = useMemo(() => ({ status, settled, refresh }), [status, settled, refresh])
  return (
    <AuthStatusContext.Provider value={value}>
      <AccountPanelContext.Provider value={registerAccountPanel}>
        <MoodleLockProvider frame={pushed}>{children}</MoodleLockProvider>
      </AccountPanelContext.Provider>
    </AuthStatusContext.Provider>
  )
}

export function useAuthStatus(): AuthStatusValue {
  const value = useContext(AuthStatusContext)
  if (!value) throw new Error('useAuthStatus must be used within an <AuthStatusProvider>')
  return value
}

// Marks an account panel as on screen while the caller is mounted, so its own solve line replaces the toast.
export function useAccountPanelShown(): void {
  const register = useContext(AccountPanelContext)
  if (!register) throw new Error('useAccountPanelShown must be used within an <AuthStatusProvider>')
  useEffect(() => register(), [register])
}
