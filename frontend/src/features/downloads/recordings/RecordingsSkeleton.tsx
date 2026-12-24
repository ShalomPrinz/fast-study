import { createPortal } from 'react-dom'
import { Trans } from '@lingui/react/macro'
import type { Scope } from '@/features/downloads/source/scope'
import type { Media } from '@/services/autoDownloader'
import MediaNote from '@/features/downloads/media-note/MediaNote'
import PausedRunsBanner from '@/features/downloads/bulk/PausedRunsBanner'
import './RecordingsSkeleton.css'

// Skeleton rows' name-bar widths: decreasing, for the ragged look of real titles.
const ROW_WIDTHS = [90, 70, 80, 55, 65]

// Paused runs live in a context, so the real banner is known before the course loads.
const noop = () => {}

// React 18 has no `inert` prop; the attribute takes the buttons out of the tab order and the click path.
const INERT = { inert: '' }

function InertBanner({ name, media }: { name: string; media: Media | null }) {
  return (
    <div className="sk-inert" {...INERT}>
      <PausedRunsBanner course={name} media={media} onSelectMedia={noop} />
    </div>
  )
}

// Videos, Materials and Assignments are the chips most courses show; Unknown appears only with content.
const CHIPS = 3

// The panel and filter row while a course loads, built from the loaded ones' own classes (controls row,
// media note, section head, cards), so heights follow the same rules at every width.
export default function RecordingsSkeleton({
  name,
  media,
  scope,
  controlsHost,
}: {
  name: string
  media: Media
  scope: Scope
  controlsHost: HTMLElement | null
}) {
  return (
    <div className="recordings-panel" aria-busy="true">
      <span className="visually-hidden">
        <Trans>Loading recordings for {name}</Trans>
      </span>
      {controlsHost &&
        createPortal(
          <div className="downloads-controls" aria-hidden="true">
            <div className="mode-toggle mode-toggle--light downloads-scope-switch">
              <span className="mode-toggle-btn">
                <span className="sk-shape sk-text">&nbsp;</span>
              </span>
              <span className="mode-toggle-btn">
                <span className="sk-shape sk-text">&nbsp;</span>
              </span>
            </div>
            <span className="downloads-controls-divider" />
            {Array.from({ length: CHIPS }, (_, i) => (
              <span className="downloads-chip" key={i}>
                <span className="sk-shape sk-text">&nbsp;</span>
              </span>
            ))}
            <span className="downloads-name-filter">
              <span className="sk-shape sk-text">&nbsp;</span>
            </span>
          </div>,
          controlsHost,
        )}
      {scope === 'new' ? (
        <div className="new-view" aria-hidden="true">
          <InertBanner name={name} media={null} />
          <section className="new-media">
            <h3 className="new-media-title">
              <span className="sk-shape sk-text">&nbsp;</span>
            </h3>
            <MediaNote media={media} ghost />
            <div className="new-section">
              <div className="new-section-head">
                <span className="new-section-title sk-shape sk-text sk-title">&nbsp;</span>
              </div>
              {ROW_WIDTHS.map((w) => (
                <div className="new-row" key={w}>
                  <span className="new-row-check sk-shape sk-icon" />
                  <div className="new-row-card">
                    <SkRow width={w} />
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
      ) : (
        <>
          <MediaNote media={media} ghost />
          <InertBanner name={name} media={media} />
          <div className="recordings-section" aria-hidden="true">
            <div className="group-header">
              <span className="sk-shape sk-text sk-title">&nbsp;</span>
              <span className="btn btn--ghost group-header-run">
                <span className="sk-shape sk-text">&nbsp;</span>
              </span>
            </div>
            <div className="recordings-section-body">
              {ROW_WIDTHS.map((w) => (
                <SkRow key={w} width={w} />
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  )
}

function SkRow({ width }: { width: number }) {
  return (
    <div className="sk-row">
      <span className="sk-shape sk-icon" />
      <span className="sk-shape sk-name" style={{ maxWidth: `${width}%` }} />
      <span className="sk-shape sk-action" />
    </div>
  )
}
