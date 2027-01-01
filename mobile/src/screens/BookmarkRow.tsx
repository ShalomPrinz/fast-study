import { useState } from 'react'
import { Trans } from '@lingui/react/macro'
import { placedIn, useBookmarks, type Spot } from '@/services/bookmarks'
import type { LibraryLecture } from '@/services/library'
import BookmarkSheet from './BookmarkSheet'
import { BookmarkIcon } from './icons'

interface Props {
  lectures: LibraryLecture[]
  onOpen(lecture: LibraryLecture, at: Spot): void
}

// The bookmarks of these lectures, a row that scrolls sideways; nothing while there are none. A tap opens the
// PDF at the spot, a long press its note and removal.
export default function BookmarkRow({ lectures, onOpen }: Props) {
  const placed = placedIn(useBookmarks(), lectures)
  const [editing, setEditing] = useState<string | null>(null)
  if (placed.length === 0) return null
  return (
    <>
      <ul className="bookmarks">
        {placed.map(({ bookmark, lecture }) => {
          const { page } = bookmark
          const note = bookmark.note.trim()
          return (
            <li key={bookmark.id}>
              <button
                type="button"
                className="bookmark"
                onClick={() => onOpen(lecture, bookmark)}
                onContextMenu={(event) => {
                  event.preventDefault()
                  setEditing(bookmark.id)
                }}
              >
                <BookmarkIcon />
                <span className="bookmark__words">
                  {note && (
                    <bdi className="bookmark__note" dir="auto">
                      {note}
                    </bdi>
                  )}
                  <span className="bookmark__where">
                    {lecture.name} · <Trans>p. {page}</Trans>
                  </span>
                </span>
              </button>
            </li>
          )
        })}
      </ul>
      {editing && <BookmarkSheet id={editing} fresh={false} onClose={() => setEditing(null)} />}
    </>
  )
}
