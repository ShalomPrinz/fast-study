import EmptyCard from '@/shared/components/EmptyCard'
import Tooltip from '@/shared/components/Tooltip'
import { useState } from 'react'
import { Plural, Trans, useLingui } from '@lingui/react/macro'
import { useAuthStatus } from '@/features/downloads/account/AuthStatusContext'
import { useEnrolledCourses } from './useEnrolledCourses'
import { useReportPickerLoading } from './usePickerLoading'
import { useLocaleHold } from '@/shared/hooks/useLocaleHold'
import type { EnrolledCourse } from '@/services/autoDownloader'
import { codeOverCap, pickerView, splitCourses } from './pickerView'
import CourseUrlPaste from './CourseUrlPaste'
import '@/styles/button.css'
import '@/styles/chip.css'
import '@/features/downloads/recordings/RecordingsSkeleton.css'
import './CoursePicker.css'

interface Props {
  // Changing it resets the paste state (typed text, failure) while the course list stays loaded.
  resetKey?: string
  // The source already saved, marked in the list and prefilled in the paste input.
  currentUrl: string
  // A URL to show in the paste input instead of `currentUrl` (a failed save's), the list still marking `currentUrl`.
  draftUrl?: string
  // A save is pending: choosing, pasting and saving are off, Cancel stays.
  disabled?: boolean
  onChoose: (course: EnrolledCourse) => void
  // A pasted URL that passed its check, was saved anyway, or is empty (clearing).
  onPaste: (url: string) => void
  onCancel: () => void
}

// Skeleton rows' name-bar widths (%): ragged, like real course titles.
const SKELETON_NAME_WIDTHS = [70, 55, 80, 45, 65]

// Picks a course's source from the enrolled courses (past ones behind a toggle) or a pasted URL; with no
// list to offer (not connected, or the site's list closed) it opens straight on the paste input.
export default function CoursePicker({
  resetKey,
  currentUrl,
  draftUrl,
  disabled,
  onChoose,
  onPaste,
  onCancel,
}: Props) {
  const { t } = useLingui()
  const { status } = useAuthStatus()
  const disconnected = status?.connected === false
  // Its names are in the locale at open, so the language stays put while it is open.
  useLocaleHold()
  const list = useEnrolledCourses(!disconnected)
  const [pasting, setPasting] = useState(false)
  const [seenKey, setSeenKey] = useState(resetKey)
  if (seenKey !== resetKey) {
    setSeenKey(resetKey)
    setPasting(false)
  }
  const [showPast, setShowPast] = useState(false)
  const view = pickerView(status, list, pasting)
  useReportPickerLoading(view === 'loading')
  const { current, past } = splitCourses(Array.isArray(list) ? list : [])

  const item = (c: EnrolledCourse) => (
    <li key={c.id}>
      <Tooltip content={disabled ? t`Saving the course source…` : c.url}>
        <button
          className={[
            'course-picker-item',
            c.url === currentUrl && 'course-picker-item--current',
            codeOverCap(c.code) && 'course-picker-item--long-code',
          ]
            .filter(Boolean)
            .join(' ')}
          aria-current={c.url === currentUrl || undefined}
          disabled={disabled}
          onClick={() => onChoose(c)}
        >
          {/* Each isolated, so the code chip leads on the page's start edge and a name in either script
              can't reorder across it. */}
          {c.code && <bdi className="chip course-picker-code">{c.code}</bdi>}
          <bdi className="course-picker-name">{c.name}</bdi>
        </button>
      </Tooltip>
    </li>
  )

  // With a source already saved the paste input leads, URL selected, above the list that marks it
  // current; otherwise it is the fallback after the list.
  const shownUrl = draftUrl ?? currentUrl
  const paste = (
    <CourseUrlPaste
      key={`${resetKey}|${draftUrl ?? ''}`}
      initial={shownUrl}
      disabled={disabled}
      onSave={onPaste}
      onCancel={onCancel}
    />
  )
  const pasteFirst = shownUrl !== '' || draftUrl !== undefined

  return (
    <div className={`course-picker course-picker--${view}`}>
      {disconnected && (
        <p className="course-picker-hint">
          {status?.unconfigured ? (
            <Trans>Choose your university in Settings first</Trans>
          ) : (
            <Trans>Connect your university account first</Trans>
          )}
        </p>
      )}
      {pasteFirst && paste}
      {view === 'loading' && (
        <div aria-busy="true">
          <span className="visually-hidden">
            <Trans>Loading your courses…</Trans>
          </span>
          <ul className="course-picker-list" aria-hidden="true">
            {SKELETON_NAME_WIDTHS.map((w) => (
              <li key={w}>
                <div className="course-picker-item course-picker-item--sk">
                  <span className="chip course-picker-code sk-shape">
                    <span className="course-picker-sk-code">0000000</span>
                  </span>
                  <span
                    className="course-picker-name sk-shape sk-text"
                    style={{ inlineSize: `${w}%` }}
                  >
                    &nbsp;
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
      {view === 'list' && (
        <>
          {current.length > 0 ? (
            <ul className="course-picker-list">{current.map(item)}</ul>
          ) : (
            <EmptyCard icon="graduation-cap" compact>
              <Trans>No current courses.</Trans>
            </EmptyCard>
          )}
          {past.length > 0 && (
            <button
              className="course-picker-past-toggle"
              aria-expanded={showPast}
              onClick={() => setShowPast((v) => !v)}
            >
              {showPast ? (
                <Trans>Hide past courses</Trans>
              ) : (
                <Plural value={past.length} one="Show # past course" other="Show # past courses" />
              )}
            </button>
          )}
          {showPast && (
            <ul className="course-picker-list course-picker-list--past">{past.map(item)}</ul>
          )}
        </>
      )}
      {pasteFirst ? null : view === 'paste' ? (
        paste
      ) : (
        <div className="course-picker-actions">
          <Tooltip content={disabled ? t`Saving the course source…` : undefined}>
            <button
              className="btn btn--ghost course-picker-paste"
              disabled={disabled}
              onClick={() => setPasting(true)}
            >
              <Trans>Paste a URL instead</Trans>
            </button>
          </Tooltip>
          <button className="btn btn--ghost" onClick={onCancel}>
            <Trans>Cancel</Trans>
          </button>
        </div>
      )}
    </div>
  )
}
