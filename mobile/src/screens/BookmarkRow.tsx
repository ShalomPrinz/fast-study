import { useState } from 'react'
import { Trans } from '@lingui/react/macro'
import { placedIn, useBookmarks, type Spot } from '@/services/bookmarks'
import type { LibraryLecture } from '@/services/library'
import BookmarkSheet from './BookmarkSheet'
import { BookmarkIcon } from './icons'

// The newest ones at the top of a list, side by side on one line.
const LATEST = 2

// Where each row was swiped to, for this run of the app: a screen under a summary is drawn again once it closes.
const swiped = new Map<string, { lead: string; left: number }>()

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
  const lead = placed[0].bookmark.id
  // A row is known by what it lists, so the same course on two screens, or Home against the offline list, keep
  // a place each.
  const place = `${latest}\n${lectures.map((l) => `${l.course}/${l.kind}/${l.name}`).join('\n')}`
  return (
    <>
      {/* Drawn anew, at its start, once a newer bookmark leads it; otherwise back where it was swiped. */}
      <ul
        key={lead}
        className={latest ? 'bookmarks bookmarks--latest' : 'bookmarks'}
        // Only a row back at its start, just drawn or shown again, so a swipe under way is never pulled back.
        ref={(el) => {
          const kept = swiped.get(place)
          if (el && kept?.lead === lead && el.scrollLeft === 0) el.scrollLeft = kept.left
        }}
        onScroll={(event) => swiped.set(place, { lead, left: event.currentTarget.scrollLeft })}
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
