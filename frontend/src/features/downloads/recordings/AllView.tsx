import EmptyCard from '@/shared/components/EmptyCard'
import { Trans, useLingui } from '@lingui/react/macro'
import type { Item, Media } from '@/services/autoDownloader'
import MediaNote from '@/features/downloads/media-note/MediaNote'
import PausedRunsBanner from '@/features/downloads/bulk/PausedRunsBanner'
import { filterItems } from './recordingFilter'
import { groupSections, sectionId } from './sections'
import SectionGroup from './SectionGroup'
import './NewView.css'

interface Props {
  course: string
  items: Item[]
  // The media to list, in display order, and the title filter.
  shown: Media[]
  query: string
  onReconnect: () => void
  // Makes sure a media's chip is on and the name filter is clear, for a paused section run whose prompt lives under it.
  onShowMedia: (media: Media) => void
  onShowNew: () => void
}

// Every discovered item of the chosen media, each media under its own heading with its note, by Moodle section.
export default function AllView({
  course,
  items,
  shown,
  query,
  onReconnect,
  onShowMedia,
  onShowNew,
}: Props) {
  const { t } = useLingui()
  const labels: Record<Media, string> = {
    video: t`Videos`,
    audio: t`Audio`,
    material: t`Materials`,
    assignment: t`Assignments`,
    unknown: t`Unknown`,
  }
  const matching = filterItems(items, query)
  const groups = shown
    .map((media) => ({ media, sections: groupSections(matching, media) }))
    .filter((g) => g.sections.length)
  return (
    <div className="new-view">
      <PausedRunsBanner
        course={course}
        media={shown[0] ?? 'video'}
        onSelectMedia={onShowMedia}
        onShowNew={onShowNew}
      />
      {!groups.length && (
        <EmptyCard icon={!shown.length ? 'file' : 'search'}>
          {!shown.length ? (
            <Trans>Choose a content type above.</Trans>
          ) : (
            <Trans>No titles match the filters.</Trans>
          )}
        </EmptyCard>
      )}
      {groups.map(({ media, sections }) => (
        <section key={media} className="new-media">
          <h3 className="new-media-title">
            {labels[media]}
            <span className="new-count">{sections.reduce((n, s) => n + s.items.length, 0)}</span>
          </h3>
          <MediaNote media={media} />
          {sections.map((section) => {
            // No run identity for the synthetic bucket: an id would collide with a real heading
            // spelled the same — see docs/DOWNLOADS.md.
            const id = section.synthetic ? null : sectionId(course, media, section.title)
            // The pile is per course and media too; one colon never matches a run id, which always has two.
            const key = id ?? `${course}:${media}`
            return (
              <SectionGroup
                key={key}
                collapseKey={key}
                section={{ ...section, id }}
                items={section.items}
                course={course}
                onReconnect={onReconnect}
              />
            )
          })}
        </section>
      ))}
    </div>
  )
}
