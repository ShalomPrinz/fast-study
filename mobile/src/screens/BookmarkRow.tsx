import { useState } from 'react'
import { Trans } from '@lingui/react/macro'
import { placedIn, useBookmarks, type Spot } from '@/services/bookmarks'
import type { LibraryLecture } from '@/services/library'
import BookmarkSheet from './BookmarkSheet'
import { BookmarkIcon } from './icons'

// The newest ones at the top of a list, side by side on one line.
const LATEST = 2

interface Props {
  lectures: LibraryLecture[]
  onOpen(lecture: LibraryLecture, at: Spot): void
  // Over the whole list rather than one course: only the newest, each with its course's name.
  latest?: boolean
}

// The bookmarks of these lectures, a row that scrolls sideways; nothing while there are none. A tap opens the
// PDF at the spot, a long press its note and removal.
export default function BookmarkRow({ lectures, onOpen, latest = false }: Props) {
  const all = placedIn(useBookmarks(), lectures)
  const placed = latest ? all.slice(0, LATEST) : all
  const [editing, setEditing] = useState<string | null>(null)
  if (placed.length === 0) return null
  return (
    <>
      {/* Drawn anew, at its start, once a newer bookmark leads it; otherwise it keeps where it was swiped. */}
      <ul
        key={placed[0].bookmark.id}
        className={latest ? 'bookmarks bookmarks--latest' : 'bookmarks'}
      >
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
                    {lecture.name} · <Trans>Page {page}</Trans>
                  </span>
                  {latest && <span className="bookmark__where">{lecture.course}</span>}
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
