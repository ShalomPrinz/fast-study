import Tooltip from '@/shared/components/Tooltip'
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import Icon, { type IconName } from '@/shared/components/Icon'
import { isOutsidePress } from '@/shared/utils/tooltip'
import './OverflowMenu.css'

export interface OverflowAction {
  label: string
  onClick: () => void
  icon?: IconName
  // Draws a line above the item, parting it from the group before.
  divided?: boolean
  // A stable modifier class for the item, for live-DOM checks (docs/TESTING.md).
  className?: string
  // Renders the item in the danger colour.
  danger?: boolean
  // Greys the item; `why` is its tooltip, saying what enables it.
  disabled?: { why: string }
}

interface Props {
  actions: OverflowAction[]
  // The trigger button's content; `className` is its whole styling.
  trigger: ReactNode
  className?: string
  // A `data-account` value for the trigger button, for live-DOM checks.
  dataAccount?: string
}

// A button opening a dropdown of actions; closes on an outside pointerdown or Escape.
export default function OverflowMenu({ actions, className, trigger, dataAccount }: Props) {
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
      <button
        type="button"
        className={className}
        data-account={dataAccount}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        {trigger}
      </button>
      {open && (
        <div className="actions-menu-list" role="menu">
          {actions.map(({ label, onClick, icon, divided, className, danger, disabled }) => (
            <Fragment key={label}>
              {divided && <div className="actions-menu-divider" role="separator" />}
              <Tooltip content={disabled?.why} placement="bottom">
                <button
                  type="button"
                  className={`actions-menu-item${danger ? ' actions-menu-item--danger' : ''}${className ? ` ${className}` : ''}`}
                  role="menuitem"
                  disabled={!!disabled}
                  onClick={() => {
                    setOpen(false)
                    onClick()
                  }}
                >
                  {icon && <Icon icon={icon} />}
                  {label}
                </button>
              </Tooltip>
            </Fragment>
          ))}
        </div>
      )}
    </div>
  )
}
