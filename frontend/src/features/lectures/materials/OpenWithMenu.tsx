import Tooltip from '@/shared/components/Tooltip'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useLingui } from '@lingui/react/macro'
import Icon from '@/shared/components/Icon'
import { isOutsidePress } from '@/shared/utils/tooltip'
import { shouldOpenUp } from './openWithPlacement'
import './OpenWithMenu.css'

// A file row's overflow menu: "Open with…" (the caller passes it only where `canOpenWith()` is true,
// Windows packaged) and, for an audio or video material, "Use as source" (`sourceHint` says why it is disabled).
export default function OpenWithMenu({
  onOpenWith,
  onUseAsSource,
  sourceDisabled = false,
  sourceHint,
}: {
  onOpenWith?: () => void
  onUseAsSource?: () => void
  sourceDisabled?: boolean
  sourceHint?: string
}) {
  const { t } = useLingui()
  const [open, setOpen] = useState(false)
  const [up, setUp] = useState(false)
  const ref = useRef<HTMLSpanElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  // Measure before paint so the list never shows clipped below the viewport.
  useLayoutEffect(() => {
    if (!open || !ref.current || !listRef.current) return
    setUp(
      shouldOpenUp(
        ref.current.getBoundingClientRect(),
        listRef.current.offsetHeight,
        window.innerHeight,
      ),
    )
  }, [open])

  // Pointerdown, not click, so a click on another button does not fire before the menu closes.
  useEffect(() => {
    if (!open) return
    function onPointerDown(e: PointerEvent) {
      if (isOutsidePress(ref.current, e.target)) setOpen(false)
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  return (
    <span className="open-with-menu" ref={ref}>
      <Tooltip content={t`More actions`}>
        <button
          className="open-with-menu-btn"
          aria-label={t`More actions`}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          <Icon icon="overflow" />
        </button>
      </Tooltip>
      {open && (
        <div className={`open-with-menu-list${up ? ' open-up' : ''}`} role="menu" ref={listRef}>
          {onOpenWith && (
            <button
              className="open-with-menu-item"
              role="menuitem"
              onClick={() => {
                setOpen(false)
                onOpenWith()
              }}
            >
              {t`Open with…`}
            </button>
          )}
          {onUseAsSource && (
            <Tooltip content={sourceHint}>
              <button
                className="open-with-menu-item"
                role="menuitem"
                disabled={sourceDisabled}
                onClick={() => {
                  setOpen(false)
                  onUseAsSource()
                }}
              >
                {t`Use as source`}
              </button>
            </Tooltip>
          )}
        </div>
      )}
    </span>
  )
}
