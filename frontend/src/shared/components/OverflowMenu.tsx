import Tooltip from '@/shared/components/Tooltip'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useLingui } from '@lingui/react/macro'
import Icon from '@/shared/components/Icon'
import { isOutsidePress } from '@/shared/utils/tooltip'
import './OverflowMenu.css'

export interface OverflowAction {
  label: string
  onClick: () => void
  // A smoke-suite selector for the one item it drives (see docs/ARCHITECTURE.md).
  testId?: string
  // A stable modifier class for the item, for live-DOM checks (docs/TESTING.md).
  className?: string
  // Renders the item in the danger colour.
  danger?: boolean
  // Greys the item; `why` is its tooltip, saying what enables it.
  disabled?: { why: string }
}

interface Props {
  actions: OverflowAction[]
  testId?: string
  className?: string
  // Replaces the ⋯ icon: the children become the whole trigger, a bare button styled by `className`.
  trigger?: ReactNode
  // A `data-account` value for the custom trigger button, for live-DOM checks.
  dataAccount?: string
}

// A ghost ⋯ button opening a dropdown of actions; closes on an outside pointerdown or Escape.
export default function OverflowMenu({ actions, testId, className, trigger, dataAccount }: Props) {
  const { t } = useLingui()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  // Pointerdown, not click: a click on another button would otherwise fire before the menu closes.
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

  if (actions.length === 0) return null

  return (
    <div className="actions-menu" ref={ref}>
      {trigger ? (
        <button
          type="button"
          className={className}
          data-testid={testId}
          data-account={dataAccount}
          onClick={() => setOpen((v) => !v)}
          aria-haspopup="menu"
          aria-expanded={open}
        >
          {trigger}
        </button>
      ) : (
        <Tooltip content={t`More actions`} placement="bottom">
          <button
            type="button"
            className={`btn btn--ghost actions-menu-btn${className ? ` ${className}` : ''}`}
            data-testid={testId}
            onClick={() => setOpen((v) => !v)}
            aria-label={t`More actions`}
            aria-haspopup="menu"
            aria-expanded={open}
          >
            <Icon icon="overflow" />
          </button>
        </Tooltip>
      )}
      {open && (
        <div className="actions-menu-list" role="menu">
          {actions.map(({ label, onClick, testId, className, danger, disabled }) => (
            <Tooltip key={label} content={disabled?.why} placement="bottom">
              <button
                type="button"
                className={`actions-menu-item${danger ? ' actions-menu-item--danger' : ''}${className ? ` ${className}` : ''}`}
                data-testid={testId}
                role="menuitem"
                disabled={!!disabled}
                onClick={() => {
                  setOpen(false)
                  onClick()
                }}
              >
                {label}
              </button>
            </Tooltip>
          ))}
        </div>
      )}
    </div>
  )
}
