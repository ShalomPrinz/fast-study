import Tooltip from '@/shared/components/Tooltip'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import {
  connectAuth,
  completeAuth,
  disconnectAuth,
  isBlockedError,
  isReconnectError,
} from '@/services/autoDownloader'
import { useAccountPanelShown, useAuthStatus } from './AuthStatusContext'
import {
  useMoodleLockState,
  useWithMoodleLock,
} from '@/features/downloads/moodle-lock/MoodleLockContext'
import { useUnreachable } from './useUnreachable'
import { moodleLocked } from '@/features/downloads/moodle-lock/moodleLock'
import { foreignSiteName } from '@/features/settings/moodle/moodleSites'
import { isMoodleBusyError } from '@/services/http'
import OverflowMenu, { type OverflowAction } from '@/shared/components/OverflowMenu'
import ConfirmModal from '@/shared/components/ConfirmModal'
import Icon from '@/shared/components/Icon'
import { toastFailure } from '@/shared/utils/failure'
import { toast } from '@/services/toaster'
import { serviceErrorNode } from '@/shared/components/ServiceError'
import { loginFailure, moodleBusyMessage, toastBlocked } from '@/features/downloads/downloadErrors'
import {
  accountView,
  captchaSeen,
  connectConfirmOpen,
  loginToast,
  type AccountPanel,
  type LoginPhase,
  type LoginToast,
} from './accountView'
import './AccountStatus.css'
import '@/styles/chip.css'
import '@/styles/button.css'

// The university account as a header fact: one chip saying where the session stands, and the one button that
// can move it — Connect starts the login on the host and the chip follows the service's pushed state, Disconnect
// drops it. `compact` (the Downloads header) folds the chip and its buttons into one chip that opens a menu of them.
export default function AccountStatus({ compact = false }: { compact?: boolean }) {
  const { t } = useLingui()
  const { status, refresh } = useAuthStatus()
  // Its unverified panel says when the captcha is solved, so the generic solve toast stays quiet meanwhile.
  useAccountPanelShown()
  const [phase, setPhase] = useState<LoginPhase>('loading')
  const [confirmDisconnect, setConfirmDisconnect] = useState(false)
  const [confirmConnect, setConfirmConnect] = useState(false)
  const withMoodleLock = useWithMoodleLock()
  const lock = useMoodleLockState()

  // Probing from here rather than from the provider is what keeps the `reconnectKey` remount
  // meaningful: it re-runs this effect, and the shared status is replaced by a fresh answer.
  useEffect(() => {
    refresh().then(() => setPhase('idle'))
  }, [refresh])

  // The service says why (timed out, window closed, a site it refuses, a bot check).
  function toastLogin(toastKind: LoginToast | null, err?: unknown) {
    if (toastKind?.kind === 'reconnect') {
      toast('error', t`The login didn't finish. Press Connect and sign in again.`)
    } else if (toastKind?.kind === 'blocked') {
      toastBlocked(toastKind.challengeWindow)
    } else if (toastKind) {
      toast('error', serviceErrorNode(toastKind.failure))
    } else if (err !== undefined && !isMoodleBusyError(err)) {
      const failure = loginFailure(err)
      if (isBlockedError(err)) toastBlocked(err.challengeWindow)
      else if (failure) toast('error', serviceErrorNode(failure))
      else if (isReconnectError(err)) toastLogin({ kind: 'reconnect' })
      else toastFailure(err)
    }
  }

  const seen = useRef(status)
  useEffect(() => {
    toastLogin(loginToast(seen.current, status))
    seen.current = status
  }, [status])

  // A token for another university is deleted by this Connect, so that one asks first.
  const foreign = foreignSiteName(status?.tokenSite)
  const foreignName = typeof foreign === 'string' ? foreign : foreign && t(foreign)

  async function handleConnect() {
    setConfirmConnect(false)
    setPhase('connecting')
    try {
      await withMoodleLock(connectAuth)
    } catch (err) {
      // A 429 only raced the push that disables this button.
      if (!isMoodleBusyError(err)) toastFailure(err)
    }
    setPhase('idle')
  }

  async function handleVerify() {
    setPhase('verifying')
    try {
      await withMoodleLock(completeAuth)
    } catch (err) {
      toastLogin(null, err)
    }
    setPhase('idle')
  }

  async function handleDisconnect() {
    setConfirmDisconnect(false)
    setPhase('disconnecting')
    try {
      await disconnectAuth()
    } catch (err) {
      toastFailure(err)
    }
    setPhase('idle')
  }

  const disconnectModal = () => (
    <ConfirmModal
      message={t`Disconnect the university account?`}
      warning={t`Connecting again needs a full login in a browser window, including two-step verification.`}
      onConfirm={handleDisconnect}
      onCancel={() => setConfirmDisconnect(false)}
    />
  )

  // Folded during render (React's adjust-state-on-prop-change), so the frame that drops the captcha reads it.
  const [seenCaptcha, setSeenCaptcha] = useState(false)
  const seenNow = captchaSeen(seenCaptcha, status)
  if (seenNow !== seenCaptcha) setSeenCaptcha(seenNow)
  const view = accountView(phase, status, seenNow)
  const unreachable = useUnreachable(view.chip === 'checking')
  // Folded the same way, so a frame that clears the foreign token or leaves Connect drops the confirm for good.
  const confirmNow = connectConfirmOpen(confirmConnect, view.chip, foreignName !== null)
  if (confirmNow !== confirmConnect) setConfirmConnect(confirmNow)
  // An open challenge window holds the lock itself, and Complete (or a new Connect) is what it waits for.
  const locked = moodleLocked(lock, view.panel === 'window')
  const lockedTitle = locked ? moodleBusyMessage() : undefined

  if (view.chip === 'checking') {
    return unreachable ? (
      <span className="chip chip--warn" data-account="unreachable">
        <Trans>Can't reach the downloader</Trans>
      </span>
    ) : (
      <span className="chip chip--neutral">
        <Trans>Checking…</Trans>
      </span>
    )
  }

  if (view.chip === 'finishing') {
    return (
      <span className="chip chip--warn">
        <Trans>finish login in the browser window</Trans>
      </span>
    )
  }

  // Nothing to connect to: the chip says what is missing, and Settings is where it is chosen.
  if (view.chip === 'unconfigured') {
    return (
      <span className="chip chip--neutral">
        <Trans>no university chosen</Trans>
      </span>
    )
  }

  // A captcha on screen is solved, a closed one reopened, a passed window retried.
  const verifyLabel =
    view.panel === 'window'
      ? t`I solved the captcha`
      : view.panel === 'closed'
        ? t`Open the captcha again`
        : view.panel === 'ready' || view.panel === 'walled'
          ? t`Try again`
          : t`I confirmed, try again`

  const foreignConfirm = confirmNow && foreignName && (
    <ConfirmModal
      message={t`You're logged in to ${foreignName}. Connecting here logs you out of it.`}
      postMessage={t`Connect anyway?`}
      onConfirm={handleConnect}
      onCancel={() => setConfirmConnect(false)}
    />
  )

  if (compact) {
    const disconnecting = phase === 'disconnecting'
    const disconnect: OverflowAction = {
      label: disconnecting ? t`disconnecting…` : t`Disconnect`,
      onClick: () => setConfirmDisconnect(true),
      danger: true,
      disabled: disconnecting ? { why: t`Disconnecting the account…` } : undefined,
    }
    const chip = (tone: string, label: ReactNode, actions: OverflowAction[], extra?: string) => (
      <OverflowMenu
        actions={actions}
        className={`chip chip--${tone} chip--menu`}
        dataAccount={view.chip}
        trigger={
          <>
            {extra && <span className="account-dot" aria-hidden="true" />}
            {label}
            <Icon icon="chevron-down" />
          </>
        }
      />
    )
    if (view.chip === 'unverified') {
      const verifying = phase === 'verifying'
      const actions: OverflowAction[] = []
      if (view.panel !== 'solved')
        actions.push({
          label: verifyLabel,
          onClick: handleVerify,
          disabled:
            lockedTitle || verifying ? { why: lockedTitle ?? t`Checking the login…` } : undefined,
        })
      actions.push(disconnect)
      return (
        <>
          {chip('warn', t`waiting for you to solve the captcha`, actions)}
          {view.panel && <BlockedPanel panel={view.panel} floating />}
          {confirmDisconnect && disconnectModal()}
        </>
      )
    }
    if (view.chip === 'connected') {
      return (
        <>
          {chip('ok', t`Connected`, [disconnect], 'dot')}
          {confirmDisconnect && disconnectModal()}
        </>
      )
    }
    const lapsed = view.chip === 'expired'
    return (
      <>
        {chip(lapsed ? 'warn' : 'danger', lapsed ? t`session expired` : t`not connected`, [
          {
            label: lapsed ? t`Reconnect` : t`Connect`,
            onClick: () => (foreignName ? setConfirmConnect(true) : void handleConnect()),
            disabled: lockedTitle ? { why: lockedTitle } : undefined,
          },
        ])}
        {foreignConfirm}
      </>
    )
  }

  if (view.chip === 'unverified') {
    return (
      <>
        <span className="chip chip--warn" data-account="unverified">
          <Trans>waiting for you to solve the captcha</Trans>
        </span>
        {view.panel !== 'solved' && (
          <Tooltip
            content={lockedTitle ?? (phase === 'verifying' ? t`Checking the login…` : undefined)}
          >
            <button
              className="btn btn--ghost"
              onClick={handleVerify}
              disabled={phase === 'verifying' || locked}
            >
              {verifyLabel}
            </button>
          </Tooltip>
        )}
        <button className="btn btn--ghost" onClick={() => setConfirmDisconnect(true)}>
          <Trans>Disconnect</Trans>
        </button>
        {view.panel && <BlockedPanel panel={view.panel} />}
        {confirmDisconnect && disconnectModal()}
      </>
    )
  }

  const expired = view.chip === 'expired'
  if (view.chip === 'connected') {
    return (
      <>
        <span className="chip chip--ok">
          <Icon icon="check" />
          <Trans>University account connected</Trans>
        </span>
        <Tooltip content={phase === 'disconnecting' ? t`Disconnecting the account…` : undefined}>
          <button
            className="btn btn--ghost"
            onClick={() => setConfirmDisconnect(true)}
            disabled={phase === 'disconnecting'}
          >
            {phase === 'disconnecting' ? t`disconnecting…` : t`Disconnect`}
          </button>
        </Tooltip>
        {confirmDisconnect && disconnectModal()}
      </>
    )
  }

  return (
    <>
      <span className={expired ? 'chip chip--warn' : 'chip chip--danger'}>
        {expired ? t`session expired` : t`not connected`}
      </span>
      <Tooltip content={lockedTitle}>
        <button
          className="btn btn--ghost"
          onClick={() => (foreignName ? setConfirmConnect(true) : void handleConnect())}
          disabled={locked}
        >
          {expired ? t`Reconnect` : t`Connect`}
        </button>
      </Tooltip>
      {foreignConfirm}
    </>
  )
}

// Why the account is not verified yet and what finishes it; the toast says the same in a line, this stays.
function BlockedPanel({ panel, floating }: { panel: AccountPanel; floating?: boolean }) {
  return (
    <div
      className={floating ? 'account-panel account-panel--floating' : 'account-panel'}
      role="status"
    >
      <p>
        <Trans>The university is checking the connection.</Trans>
      </p>
      <p>
        {panel === 'window' && (
          <Trans>
            A window opened on the university site. Solve the captcha there, and the connection
            finishes by itself.
          </Trans>
        )}
        {panel === 'solved' && <Trans>The captcha is solved. Finishing the connection…</Trans>}
        {panel === 'closed' && (
          <Trans>
            The window was closed before the captcha was solved. Press “Open the captcha again” to
            bring it back.
          </Trans>
        )}
        {panel === 'ready' && (
          <Trans>
            The window on the university site passed, with no captcha to solve. Press “Try again”.
          </Trans>
        )}
        {panel === 'walled' && (
          <Trans>
            The university site is refusing requests right now. Wait a few minutes, then press “Try
            again”.
          </Trans>
        )}
        {panel === 'own-browser' && (
          <Trans>
            Open the university site in your browser and solve the captcha there, then press “I
            confirmed, try again”.
          </Trans>
        )}
        {panel === 'unknown' && (
          <Trans>
            Use the window that opened on the university site, or open the site in your browser, and
            solve the captcha there. Then press “I confirmed, try again”.
          </Trans>
        )}
      </p>
    </div>
  )
}
