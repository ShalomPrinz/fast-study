import { useRef } from 'react'
import { useLingui } from '@lingui/react/macro'
import { ClearIcon, SearchIcon } from './icons'

interface Props {
  query: string
  onQuery(query: string): void
  onFocus(): void
}

export default function SearchRow({ query, onQuery, onFocus }: Props) {
  const { t } = useLingui()
  const input = useRef<HTMLInputElement>(null)
  const label = t`Search summaries`
  return (
    <form
      className="search"
      role="search"
      onSubmit={(event) => {
        // The results are already there: the keyboard's search key only puts the keyboard away.
        event.preventDefault()
        input.current?.blur()
      }}
    >
      <label className="search__field">
        <SearchIcon />
        <input
          ref={input}
          className="search__input"
          type="search"
          aria-label={label}
          placeholder={label}
          enterKeyHint="search"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          value={query}
          onChange={(event) => onQuery(event.target.value)}
          onFocus={onFocus}
        />
      </label>
      {query !== '' && (
        <button
          type="button"
          className="search__clear"
          aria-label={t`Clear search`}
          onClick={() => {
            onQuery('')
            input.current?.focus()
          }}
        >
          <ClearIcon />
        </button>
      )}
    </form>
  )
}
