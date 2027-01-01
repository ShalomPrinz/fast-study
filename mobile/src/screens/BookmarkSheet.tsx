import { useEffect, useId, useRef } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import { bookmarks, NOTE_MAX, useBookmarks } from '@/services/bookmarks'
import { createBackEntry } from './backEntry'

interface Props {
  id: string
  // Just made by a long press, rather than opened again.
  fresh: boolean
  onClose(): void
}

// A bookmark's optional note and its removal, in a sheet from the bottom of the screen. The note is kept as
// it is typed, so however the sheet closes nothing is lost; Android's back closes the sheet first.
export default function BookmarkSheet({ id, fresh, onClose }: Props) {
  const { t } = useLingui()
  const dialog = useRef<HTMLDialogElement>(null)
  const title = useId()
  const close = useRef(onClose)
  close.current = onClose
  const bookmark = useBookmarks().find((b) => b.id === id)
  // A tap that ends on the dimmed page closes it only if it began there, never the long press's own lift.
  const downOnBackdrop = useRef(false)

  useEffect(() => {
    const shown = dialog.current
    shown?.showModal()
    shown?.focus()
    const entry = createBackEntry(window, 'bookmark', () => close.current())
    entry.set(true)
    return () => {
      entry.set(false)
      entry.dispose()
      shown?.close()
    }
  }, [])

  useEffect(() => {
    if (!bookmark) onClose()
  }, [bookmark, onClose])
  if (!bookmark) return null
  const { page } = bookmark

  return (
    <dialog
      ref={dialog}
      className="sheet"
      tabIndex={-1}
      aria-labelledby={title}
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onPointerDown={(event) => {
        downOnBackdrop.current = event.target === event.currentTarget
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && downOnBackdrop.current) onClose()
      }}
    >
      <form
        className="sheet__body"
        method="dialog"
        onSubmit={(event) => {
          event.preventDefault()
          onClose()
        }}
      >
        <span className="sheet__handle" aria-hidden="true" />
        <h2 className="sheet__title" id={title}>
          {fresh ? <Trans>Bookmark saved</Trans> : <Trans>Bookmark</Trans>}
        </h2>
        <p className="sheet__text">
          {bookmark.name} · <Trans>Page {page}</Trans>
        </p>
        <label className="field bookmark-note">
          <span className="field__label">
            <Trans>Note (optional)</Trans>
          </span>
          <input
            className="field__input"
            dir="auto"
            enterKeyHint="done"
            maxLength={NOTE_MAX}
            value={bookmark.note}
            onChange={(event) => bookmarks.setNote(id, event.target.value)}
          />
        </label>
        <button type="submit" className="button button--primary">
          <Trans>Save</Trans>
        </button>
        <button
          type="button"
          className="button button--quiet bookmark-remove"
          aria-label={t`Remove the bookmark`}
          onClick={() => bookmarks.remove(id)}
        >
          <Trans>Remove</Trans>
        </button>
      </form>
    </dialog>
  )
}
