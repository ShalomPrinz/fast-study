import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { filterOptions } from '@/shared/utils/filterOptions'
import { nextIndex } from '@/shared/utils/listbox'
import './Combobox.css'

interface Props {
  id: string
  value: string
  options: readonly string[]
  onChange: (value: string) => void
  // Fired only when an option is chosen, never for typed text.
  onPick?: (option: string) => void
  onBlur?: () => void
  placeholder?: string
  // Classes for the wrapper and the input, so the host sets layout and the input's look.
  className?: string
  inputClassName?: string
  ariaLabel?: string
  dir?: 'auto' | 'ltr' | 'rtl'
  disabled?: boolean
  testId?: string
  // Focuses the input on mount with the caret after its text, for a field a click just revealed.
  autoFocus?: boolean
}

// Free text with the options as an ARIA combobox listbox; unedited since focus it lists every option,
// so a prefilled value never hides the others, and only typed text filters.
export default function Combobox({
  id,
  value,
  options,
  onChange,
  onPick,
  onBlur,
  placeholder,
  className,
  inputClassName,
  ariaLabel,
  dir,
  disabled,
  testId,
  autoFocus,
}: Props) {
  const [open, setOpen] = useState(false)
  const [edited, setEdited] = useState(false)
  const [active, setActive] = useState(-1)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const key = value.trim().toLowerCase()
  const shown = filterOptions(options, value, edited)
  const exacts = key ? options.filter((o) => o.toLowerCase() === key) : []
  const exactMatch = exacts.length === 1 ? exacts[0] : undefined
  const expanded = open && !disabled && shown.length > 0
  const listId = `${id}-listbox`
  const optionId = (i: number) => `${id}-option-${i}`

  // Opens on the full list with the current value highlighted, as if nothing was typed yet.
  function show() {
    setOpen(true)
    setEdited(false)
    setActive(options.findIndex((o) => o.toLowerCase() === key))
  }

  function pick(option: string) {
    onChange(option)
    onPick?.(option)
    setOpen(false)
    setEdited(false)
  }

  useEffect(() => {
    const input = inputRef.current
    if (!autoFocus || !input) return
    input.focus()
    input.setSelectionRange(input.value.length, input.value.length)
  }, [])

  useEffect(() => {
    if (expanded && active >= 0)
      listRef.current?.children[active]?.scrollIntoView?.({ block: 'nearest' })
  }, [expanded, active])

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (shown.length === 0) return
      e.preventDefault()
      if (!open) return show()
      setActive((i) => nextIndex(e.key, i, shown.length) ?? i)
    } else if (e.key === 'Enter' && expanded && active >= 0 && active < shown.length) {
      e.preventDefault()
      pick(shown[active])
    } else if (e.key === 'Enter' && exactMatch !== undefined) {
      // Nothing highlighted: typed text equal to exactly one option picks it.
      e.preventDefault()
      pick(exactMatch)
    } else if (e.key === 'Escape' && open) {
      e.preventDefault()
      setOpen(false)
    }
  }

  return (
    <div className={className ? `combobox ${className}` : 'combobox'}>
      <input
        ref={inputRef}
        id={id}
        data-testid={testId}
        className={inputClassName}
        aria-label={ariaLabel}
        dir={dir}
        disabled={disabled}
        role="combobox"
        aria-expanded={expanded}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={expanded && active >= 0 ? optionId(active) : undefined}
        autoComplete="off"
        value={value}
        placeholder={placeholder}
        onChange={(e) => {
          onChange(e.target.value)
          setOpen(true)
          setEdited(true)
          setActive(-1)
        }}
        onFocus={show}
        onClick={() => !open && show()}
        onBlur={() => {
          setOpen(false)
          onBlur?.()
        }}
        onKeyDown={onKeyDown}
      />
      {expanded && (
        <ul id={listId} ref={listRef} className="combobox-listbox" role="listbox">
          {shown.map((option, i) => (
            <li
              key={option}
              id={optionId(i)}
              role="option"
              aria-selected={i === active}
              className={
                i === active ? 'combobox-option combobox-option--active' : 'combobox-option'
              }
              // Keeps focus on the input, so its blur does not close the list before the click lands.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(option)}
              onMouseEnter={() => setActive(i)}
            >
              {option}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
