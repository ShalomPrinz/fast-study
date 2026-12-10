import { useEffect, useId } from 'react'
import { useLingui } from '@lingui/react/macro'
import type { Item } from '@/services/autoDownloader'
import RecordingRow from '@/features/downloads/rows/RecordingRow'
import PlaylistGroup from './PlaylistGroup'
import GroupHeader from './GroupHeader'
import BulkRunControls from '@/features/downloads/bulk/BulkRunControls'
import BulkRunNotes from '@/features/downloads/bulk/BulkRunNotes'
import { useJobsByRef } from '@/shared/contexts/DownloadJobsContext'
import { useRowEdits, useRowLocksMap } from '@/features/downloads/session/RowEditsContext'
import { IDLE_EXPAND, useAllExpansions } from '@/features/downloads/session/RowExpansionsContext'
import { usePlaylistRuns, useSectionRun } from '@/features/downloads/bulk/SectionRunsContext'
import { useMoodleLockState } from '@/features/downloads/moodle-lock/MoodleLockContext'
import { moodleLocked } from '@/features/downloads/moodle-lock/moodleLock'
import {
  expandSection,
  toggleSection,
  useSectionOpen,
} from '@/features/downloads/session/SectionCollapseContext'
import { useCourseTreeContext } from '@/shared/contexts/CourseTreeContext'
import { inCourseCount, rowDone } from '@/features/downloads/rows/rowDone'
import { useBulkRun } from '@/features/downloads/bulk/useBulkRun'
import { anyRunBusy, bulkGate } from '@/features/downloads/bulk/runStatus'
import { courseRunId, leafCount, sectionTitle } from './sections'
import './SectionGroup.css'

interface Props {
  // `id` keys the section's run (`${course}:${media}:${title}`), null for the synthetic pile, whose
  // title is ours rather than Moodle's.
  section: { id: string | null; title: string; synthetic: boolean }
  // The section's collapse key: `id`, or a course- and media-qualified one for the synthetic pile.
  collapseKey: string
  items: Item[]
  course: string
  onReconnect: () => void
}

// One Moodle section: starts its bulk run and reflects it, above its rows and playlists.
// See docs/BULK.md.
export default function SectionGroup({ section, collapseKey, items, course, onReconnect }: Props) {
  const { t } = useLingui()
  const jobsByRef = useJobsByRef()
  const edits = useRowEdits()
  const locks = useRowLocksMap()
  // The whole map: the bulk queue needs every playlist's children, and "Download all" needs to know
  // they are all expanded. The rows themselves subscribe per ref.
  const expansions = useAllExpansions()
  const id = section.id
  // Our own label, so translated here, media-neutral since it spans segments; a Moodle heading spelled
  // the same passes through untouched.
  const label = section.synthetic ? t`Other links` : sectionTitle(section.title)
  const bulk = useBulkRun(id, course, label)
  const locked = moodleLocked(useMoodleLockState())
  // A playlist's run, or this course's New-view course run, over rows this section's run would queue too.
  const playlistRuns = usePlaylistRuns(id)
  const courseRun = useSectionRun(courseRunId(course))
  const otherRunBusy = anyRunBusy([...playlistRuns, courseRun], course, jobsByRef)
  const paused = bulk.run?.status === 'paused'
  const open = useSectionOpen(collapseKey)
  const bodyId = useId()

  // A parked run's passcode prompt lives in the body, so a pause opens the section.
  useEffect(() => {
    if (paused) expandSection(collapseKey)
  }, [paused, collapseKey])

  const childrenOf = (ref: string) => (expansions[ref] ?? IDLE_EXPAND).children
  const allExpanded = items.every((i) => !i.expandable || childrenOf(i.ref) !== null)
  // The header's count and the button's are the leaves the run would queue, not the rows shown.
  const leaves = leafCount(items, childrenOf)
  const { courses } = useCourseTreeContext()
  const inCourse = inCourseCount(items, childrenOf, (i) =>
    rowDone(i, edits[i.ref], locks[i.ref], courses, course),
  )
  const gate = bulkGate({
    ready: allExpanded,
    busy: bulk.state.busy,
    otherBusy: otherRunBusy,
    locked,
  })

  // A playlist contributes its children, never its own ref — the backend rejects that.
  // A row auto declared unsupported is never selected into a run.
  const queue = () =>
    items
      .flatMap((item) => (item.expandable ? (childrenOf(item.ref) ?? []) : [item]))
      .filter((item) => !item.unsupported)

  return (
    <div className="recordings-section">
      <GroupHeader
        scope="section"
        title={label}
        count={leaves}
        inCourse={inCourse}
        toggle={{
          open,
          loading: false,
          controls: bodyId,
          onClick: () => toggleSection(collapseKey),
        }}
      >
        {id !== null && (
          <BulkRunControls
            scope="section"
            bulk={bulk}
            count={leaves}
            gate={gate}
            onStart={() => void bulk.start(queue(), true)}
          />
        )}
      </GroupHeader>

      {/* Hidden, not unmounted: the rows and the prompt hold in-flight download and passcode state. */}
      <div id={bodyId} className="recordings-section-body" hidden={!open}>
        <BulkRunNotes bulk={bulk} scope="section" />

        {items.map((item) =>
          item.expandable ? (
            <PlaylistGroup
              key={item.ref}
              item={item}
              course={course}
              sectionKey={id}
              sectionBusy={bulk.state.busy}
              onReconnect={onReconnect}
            />
          ) : (
            <RecordingRow
              key={item.ref}
              item={item}
              edit={edits[item.ref]}
              lock={locks[item.ref]}
              course={course}
              onReconnect={onReconnect}
            />
          ),
        )}
      </div>
    </div>
  )
}
