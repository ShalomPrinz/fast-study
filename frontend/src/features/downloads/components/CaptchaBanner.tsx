import { useEffect, useRef, useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import Tooltip from '@/shared/components/Tooltip'
import { useAuthStatus } from '@/features/downloads/contexts/AuthStatusContext'
import { showWindow } from '@/features/downloads/services/autoDownloader'
import { captchaWait } from '@/features/downloads/utils/captchaBanner'
import { toastFailure } from '@/shared/utils/failure'
import './CaptchaBanner.css'
import '@/styles/button.css'

// Route-independent: while a FastStudy-opened Chrome window waits on a captcha, a strip atop the content
// says so and offers to raise that window, which the OS may have left behind the user's work.
export default function CaptchaBanner() {
  const { t } = useLingui()
  const { status } = useAuthStatus()
  const [busy, setBusy] = useState(false)
  const wait = captchaWait(status)
  const shown = wait !== null
  const ref = useRef<HTMLDivElement>(null)
  // Publishes the banner's live height on :root so the toast container (outside Layout) sits below it.
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const root = document.documentElement
    const observer = new ResizeObserver(() =>
      root.style.setProperty('--captcha-banner-h', `${el.offsetHeight}px`),
    )
    observer.observe(el)
    return () => {
      observer.disconnect()
      root.style.removeProperty('--captcha-banner-h')
    }
  }, [shown])
  if (!wait) return null

  async function handleShow() {
    setBusy(true)
    try {
      await showWindow()
    } catch (err) {
      // A 409 raced the frame that hides this banner; it still says so.
      toastFailure(err)
    }
    setBusy(false)
  }

  return (
    <div ref={ref} className={`captcha-banner captcha-banner--${wait}`} role="status">
      <span className="captcha-banner-dot" aria-hidden="true" />
      <span className="captcha-banner-text">
        {wait === 'zoom' ? (
          <Trans>
            Zoom is asking for a captcha in a Chrome window. The download continues once you solve
            it.
          </Trans>
        ) : (
          <Trans>
            The university site is asking for a captcha in a Chrome window. Solve it there to
            continue.
          </Trans>
        )}
      </span>
      <Tooltip content={busy ? t`Opening the captcha window…` : undefined}>
        <button
          type="button"
          className="btn btn--primary captcha-banner-show"
          disabled={busy}
          onClick={handleShow}
        >
          <Trans>Show captcha window</Trans>
        </button>
      </Tooltip>
    </div>
  )
}
