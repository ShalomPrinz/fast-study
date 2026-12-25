import Tooltip from '@/shared/components/Tooltip'
import { memo, useEffect, useId, useState } from 'react'
import { Link } from 'react-router-dom'
import { Plural, Trans, useLingui } from '@lingui/react/macro'
import { msg } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'
import { useCourseTreeContext } from '@/shared/contexts/CourseTreeContext'
import { useRunnerStatus } from '@/shared/contexts/RunnerStatusContext'
import { isLectureRenameLocked } from '@/features/lectures/rename/renameLock'
import { lectureTrack, lecturesOnly } from '@/shared/utils/courseTree'
import ConfirmModal from '@/shared/components/ConfirmModal'
import Combobox from '@/shared/components/Combobox'
import type { Item, ProbedMedia } from '@/services/autoDownloader'
import PasscodePrompt from '@/features/downloads/bulk/PasscodePrompt'
import RecordingJobList, { JobStatusText } from '@/features/downloads/jobs/RecordingJobList'
import SkippedMark from './SkippedMark'
import type { JobProgress } from '@/shared/contexts/DownloadJobsContext'
import { jobsForTarget, rowStatus, useRowJobs } from '@/shared/contexts/DownloadJobsContext'
import type { RowEdit, RowLock } from '@/features/downloads/session/RowEditsContext'
import { useRowEdit } from '@/features/downloads/session/RowEditsContext'
import {
  assignmentFilesOf,
  existingAssignmentNames,
  existingNames,
  hasResource,
  holdsOtherSource,
  isAssignmentDone,
  materialHeldAt,
  materialHolders,
  materialsOf,
  overwritesSource,
  splitSiblings,
  sourceHolder,
} from '@/features/downloads/existingItems'
import { useRecordingDownload } from './useRecordingDownload'
import { useCancelJobs } from './useCancelJobs'
import { assignmentRoute, lectureRoute } from '@/shared/utils/url'
import { rowAction } from './rowAction'
import { anyDownloadInto, useUnsupportedTarget } from '@/features/downloads/bulk/SectionRunsContext'
import { unsupportedReason } from './unsupportedItem'
import { useMoodleLockState } from '@/features/downloads/moodle-lock/MoodleLockContext'
import { rowLocked } from '@/features/downloads/moodle-lock/moodleLock'
import { moodleBusyMessage } from '@/features/downloads/downloadErrors'
import '@/styles/source-row.css'
import '@/styles/button.css'
import '@/styles/chip.css'
import '@/styles/segmented.css'
import '@/styles/pipeline-card.css'
import '@/features/downloads/DownloadsView.css'
import './RecordingRow.css'
import { formatDateTime } from '@/shared/utils/format'
import Icon from '@/shared/components/Icon'

interface Props {
  item: Item
  edit: RowEdit | undefined
  lock: RowLock | undefined
  course: string
  onReconnect: () => void
}

// The resolved-type chip's copy; an unresolved 'unknown' row shows '?'.
const RESOLVED_LABEL: Record<ProbedMedia | 'unsupported', MessageDescriptor> = {
  video: msg`Video`,
  audio: msg`Audio`,
  unsupported: msg`Unsupported`,
}

// One recording as a one-line card (its save target a chip that unfolds the editor beneath); a playlist is `PlaylistGroup`. Memoized on its own `edit`
// slice, so typing in one card leaves its siblings untouched.
const RecordingRow = memo(function RecordingRow({ item, edit, lock, course, onReconnect }: Props) {
  const { t } = useLingui()
  const { courses } = useCourseTreeContext()
  // Name/kind live in SectionGroup so this row and the bulk queue agree.
  const {
    kind,
    suggestion,
    value,
    name: effectiveName,
    setName,
    setKind,
  } = useRowEdit(item, edit, course, lock)
  // The actual downloads (one bar each) of this row's `ref` in this course: a running one by ref,
  // a settled one by current name and kind; a running download re-attaches after a reload. Subscribed per row, so another
  // row's job change doesn't re-render this one.
  const jobs = jobsForTarget(useRowJobs(course, item.ref), effectiveName, kind)
  // Auto's cached probe answer, updated in place by a download this session (single-row or bulk) —
  // so the type column resolves on the same interaction, with no re-list.
  const resolved = item.resolvedMedia
  // Only an 'unknown' (Google Drive) row has a type worth showing; elsewhere it restates the segment.
  const unknown = item.media === 'unknown'
  // Auto declared the type unsupported (a material the app can't store), or a probe or run found it so.
  const runTarget = useUnsupportedTarget(course, item.ref)
  // Only unknown and material rows take the verdict; a video or zoom row keeps its own flow.
  const verdictRow = unknown || item.media === 'material' || resolved === 'material'
  const typeReason = verdictRow
    ? (unsupportedReason(item.unsupported) ?? unsupportedReason(runTarget))
    : null
  const unsupported =
    verdictRow && (resolved === 'unsupported' || typeReason !== null || runTarget !== null)
  const verdict =
    resolved === 'video' || resolved === 'audio' || resolved === 'unsupported'
      ? resolved
      : undefined
  // A material row (declared or probe-resolved) attaches a file to an existing lecture instead of creating one.
  const material = (resolved ?? item.media) === 'material'
  // An assignment row files into a named assignment: no kind, no lecture, so the pipeline never touches it.
  const assignment = item.media === 'assignment'
  // An audio never splits into parts, so it has no siblings to overwrite.
  const audio = (resolved ?? item.media) === 'audio'
  // The split siblings on disk a video row could overwrite (a zoom recording lands as `${name}.1`/`.2`),
  // so both the overwrite confirm and the pipeline lock cover them.
  const siblings =
    material || assignment || audio ? [] : splitSiblings(effectiveName, kind, courses, course)
  const {
    download,
    retryClip,
    pending,
    retryingId,
    failed: queueFailed,
    passcode,
  } = useRecordingDownload({
    item,
    course,
    name: effectiveName,
    kind,
    siblings,
    onReconnect,
  })

  const id = useId()
  const [open, setOpen] = useState(false)
  const { cancelling, cancel } = useCancelJobs(jobs, item.title)
  const onlyLectures = lecturesOnly(courses, course, false)
  // A lectures-only course lists its recitations among the lectures, so a material can reach either.
  const node = courses.find((c) => c.name === course)
  const attachable = assignment
    ? existingAssignmentNames(courses, course)
    : onlyLectures && node
      ? lectureTrack(node).map((i) => i.name)
      : existingNames(kind, courses, course)
  // Non-blocking state note: a material download appends, so the count is shown rather than confirmed.
  const materialCount = material ? materialsOf(effectiveName, kind, courses, course).length : 0
  // Every file of one assignment lands in the same node, so the target's file count is shown instead.
  const fileCount = assignment ? assignmentFilesOf(effectiveName, courses, course).length : 0
  // A file into a done assignment keeps the mark, so say so rather than confirm.
  const assignmentDone = assignment && isAssignmentDone(effectiveName, courses, course)
  // Live tree, so a completed download's SSE refresh flips the card green.
  // A material is green per target: only the typed lecture holding it counts, the rest is a note.
  const alreadyDownloaded = material
    ? materialHeldAt(item.ref, effectiveName, kind, courses, course)
    : hasResource(
        { ref: item.ref, media: item.media, resolvedMedia: resolved },
        effectiveName,
        kind,
        courses,
        course,
      )
  const alsoIn =
    material && !alreadyDownloaded
      ? materialHolders(item.ref, courses, course)
          .filter((h) => !(h.name === effectiveName && h.kind === kind))
          .map((h) => h.name)
      : []
  // Past two holders the note stays one line: the first two, then a count.
  const alsoInNames =
    alsoIn.length > 2 ? `${alsoIn.slice(0, 2).join(', ')} +${alsoIn.length - 2}` : alsoIn.join(', ')
  // The lecture holds a video from another source: warn instead of "In course"; Download still confirms.
  const otherVideo = holdsOtherSource(
    { ref: item.ref, media: item.media, resolvedMedia: resolved },
    effectiveName,
    kind,
    courses,
    course,
  )
  // A multi-clip recording (jobs.length > 1) turns the main button into a label.
  const status = rowStatus(jobs)
  const split = jobs.length > 1
  const downloading = status === 'running'
  // Name and kind pick the target this row's bars are scoped to, so they hold still while it downloads.
  const editLocked = pending || retryingId !== null || downloading
  const lockHint = t`Can't change while downloading`
  const failed = queueFailed || status === 'error'
  const action = rowAction({ pending, unsupported, failed, done: status === 'done' })
  // The pipeline is running or queued on a lecture this row would write; the hook re-checks on start.
  const { status: runner } = useRunnerStatus()
  const inPipeline =
    !assignment &&
    [effectiveName, ...siblings].some((n) => isLectureRenameLocked(runner, course, n, kind))
  const busyTitle = t`Can't download while this lecture is being processed or waiting in line`
  // Download, Download again and clip retry wait out the lock only on a row auto flagged `moodle`.
  const locked = rowLocked(item.moodle, useMoodleLockState())
  const lockedTitle = locked ? moodleBusyMessage() : undefined

  // Pending overwrite or same-lecture confirm: `message` is what the modal shows, `run` is what a Yes replays
  // (the whole-row download or one clip's retry). Null means no modal.
  const [confirm, setConfirm] = useState<{ message: string; run: () => void } | null>(null)

  const otherDownloadMessage = (name: string) =>
    t`Another download into ${name} in ${course} is already going, and the later one replaces the earlier. Download anyway?`

  // A material appends as the next material.N.<ext> and an assignment file lands beside its siblings;
  // lazy zoom splits are a video-only hazard, so neither row confirms — the row's count is the signal.
  const onDownloadClick = () => {
    if (material || assignment) {
      download()
      return
    }
    // Ahead of the overwrite confirm, so a row that would get both asks once.
    if (anyDownloadInto(course, kind, effectiveName, item.ref, !audio)) {
      setConfirm({ message: otherDownloadMessage(effectiveName), run: download })
      return
    }
    // Re-downloading overwrites an existing video, so confirm first — an unprobed 'unknown' too, since
    // it may be a video. Exact match takes precedence; only otherwise warn if a zoom split
    // ('${name}.1'/'.2') exists — this row might split onto it.
    const overwrites = overwritesSource(
      { media: item.media, resolvedMedia: resolved },
      effectiveName,
      kind,
      courses,
      course,
    )
    if (overwrites) {
      setConfirm({
        message: t`${effectiveName} already exists in ${course}. Download again and overwrite?`,
        run: download,
      })
      return
    }
    if (siblings.length) {
      const existing = siblings.join(', ')
      setConfirm({
        message: t`${effectiveName} may split into parts that overwrite existing ${existing} in ${course}. Download anyway?`,
        run: download,
      })
    } else download()
  }

  // A per-clip button in a split row confirms for a done clip, which it overwrites, or one another download
  // is writing; an errored or cancelled clip left nothing to overwrite, so it starts straight away.
  const onClipAction = (job: JobProgress) => {
    const run = () => retryClip(job)
    if (anyDownloadInto(job.course, job.kind, job.title, job.ref, false))
      setConfirm({ message: otherDownloadMessage(job.title), run })
    else if (job.status === 'done')
      setConfirm({
        message: t`${job.title} already exists in ${course}. Download again and overwrite?`,
        run,
      })
    else run()
  }

  const kindLabel = kind === 'recitation' ? t`Recitation` : t`Lecture`
  // The folded chip's lead: a lectures-only course has no kind, an assignment is its own thing.
  const targetLead = assignment ? t`Assignment` : onlyLectures ? null : kindLabel
  const targetTitle = t`Change where this is saved`
  // A settled, non-split row's chip is the green link into the lecture it landed in.
  const settled = !split && !downloading && alreadyDownloaded && !failed
  // A video's chip names the lecture that holds it (renamed or custom-named ones differ from the suggestion).
  const holder = !material && !assignment ? sourceHolder(item.ref, courses, course) : undefined
  const shownName = holder?.name ?? effectiveName
  const targetLink = assignment
    ? assignmentRoute(course, effectiveName)
    : lectureRoute(course, shownName, holder?.kind ?? kind)
  // A lock folds the editor for good: it stays folded once the job ends rather than reopening.
  useEffect(() => {
    if (editLocked) setOpen(false)
  }, [editLocked])
  const editorOpen = open && !editLocked
  const targetChip = (
    <Tooltip content={editLocked ? lockHint : targetTitle}>
      <button
        type="button"
        className="chip chip--neutral recording-target"
        aria-expanded={editorOpen}
        disabled={editLocked}
        onClick={() => setOpen((o) => !o)}
      >
        <Icon icon="edit" />
        {targetLead && <span>{targetLead} ·</span>}
        <bdi className="recording-target-name">{effectiveName}</bdi>
      </button>
    </Tooltip>
  )

  return (
    <div
      className={[
        'recording-card',
        downloading && 'recording-card--downloading',
        alreadyDownloaded && 'recording-card--downloaded',
        unsupported && 'recording-card--unsupported',
        editorOpen && 'recording-card--editing',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <div className="recording-card-line">
        <span className="recording-heading">
          <Tooltip content={item.title}>
            <span className="recording-title" dir="auto">
              {item.title}
            </span>
          </Tooltip>
          {item.modifiedAt !== undefined && (
            <Tooltip content={t`Last modified on Moodle`}>
              <span className="recording-modified">{formatDateTime(item.modifiedAt)}</span>
            </Tooltip>
          )}
          {unknown && (
            <Tooltip content={t`File type`}>
              <span className="chip chip--neutral">
                {verdict ? t(RESOLVED_LABEL[verdict]) : '?'}
              </span>
            </Tooltip>
          )}
          <SkippedMark course={course} refKey={item.ref} />
        </span>

        {downloading && <JobStatusText jobs={jobs} />}

        {settled ? (
          <span className="recording-settled">
            <Tooltip content={t`Open in the course`}>
              <Link className="chip chip--ok recording-done-link" to={targetLink}>
                <Icon icon="check" />
                {material ? (
                  <Trans>In {effectiveName}</Trans>
                ) : (
                  <>
                    <Trans>In course</Trans> ·{' '}
                    <bdi className="recording-target-name">{shownName}</bdi>
                  </>
                )}
              </Link>
            </Tooltip>
            <Tooltip content={editLocked ? lockHint : targetTitle}>
              <button
                type="button"
                className="recording-target-edit"
                aria-label={targetTitle}
                aria-expanded={editorOpen}
                disabled={editLocked}
                onClick={() => setOpen((o) => !o)}
              >
                <Icon icon="edit" />
              </button>
            </Tooltip>
          </span>
        ) : (
          targetChip
        )}

        {downloading ? (
          <Tooltip content={cancelling ? t`Cancelling…` : undefined}>
            <button
              className="btn btn--ghost recording-download-btn"
              onClick={() => void cancel()}
              disabled={cancelling}
            >
              {cancelling ? <span className="recording-spinner" /> : t`Cancel`}
            </button>
          </Tooltip>
        ) : split ? (
          // Per-clip buttons own re-download/retry, so the main button is just a status label here.
          <span className="btn recording-download-btn recording-download-btn--label">
            {status === 'error'
              ? t`Failed ✗`
              : status === 'cancelled'
                ? t`Cancelled`
                : t`Downloaded ✓`}
          </span>
        ) : settled ? (
          // An always-visible icon (keyboard- and touch-reachable) through the same handler,
          // which turns a settled row into the overwrite confirm.
          <Tooltip
            content={
              pending
                ? t`Starting the download…`
                : inPipeline
                  ? busyTitle
                  : (lockedTitle ?? t`Download again`)
            }
          >
            <button
              className="pipeline-icon-btn"
              onClick={onDownloadClick}
              disabled={pending || inPipeline || locked}
              aria-label={t`Download again`}
            >
              <Icon icon="rotate" />
            </button>
          </Tooltip>
        ) : (
          <>
            {otherVideo && !failed && status !== 'cancelled' && (
              <Tooltip content={t`This lecture holds a different source`}>
                <span className="chip chip--warn">
                  <Icon icon="warning" />
                  <Trans>Not in course</Trans>
                </span>
              </Tooltip>
            )}
            {/* A cancelled download is a neutral outcome: a chip naming it, with the plain Download. */}
            {status === 'cancelled' && !failed && (
              <span className="chip chip--neutral recording-cancelled">
                <Trans>Cancelled</Trans>
              </span>
            )}
            <Tooltip
              content={
                pending
                  ? t`Starting the download…`
                  : unsupported
                    ? (typeReason ?? t`The downloader can't fetch this file`)
                    : inPipeline
                      ? busyTitle
                      : lockedTitle
              }
            >
              <button
                className={`btn recording-download-btn ${unsupported || failed ? 'btn--ghost' : 'btn--primary'}`}
                onClick={onDownloadClick}
                disabled={pending || unsupported || inPipeline || locked}
              >
                {action === 'pending' ? (
                  <span className="recording-spinner" />
                ) : action === 'retry' ? (
                  t`Retry ✗`
                ) : action === 'done' ? (
                  t`Downloaded ✓`
                ) : (
                  t`Download`
                )}
              </button>
            </Tooltip>
          </>
        )}
      </div>

      {editorOpen && (
        <div className="recording-card-line recording-editor">
          <span className="recording-save-label">
            <Trans>Save as</Trans>
          </span>

          {/* A lectures-only course saves every new recording as a lecture. */}
          {!onlyLectures && !assignment && (
            <div className="mode-toggle mode-toggle--light">
              <button
                className={kind === 'lecture' ? 'mode-toggle-btn active' : 'mode-toggle-btn'}
                onClick={() => setKind('lecture')}
              >
                <Trans>Lecture</Trans>
              </button>
              <button
                className={kind === 'recitation' ? 'mode-toggle-btn active' : 'mode-toggle-btn'}
                onClick={() => setKind('recitation')}
              >
                <Trans>Recitation</Trans>
              </button>
            </div>
          )}

          {/* Material and assignment rows pick an existing lecture or assignment, so the input offers
              them — while staying free text, since the target may not exist yet. */}
          <div className="recording-name-field">
            <Combobox
              id={id}
              inputClassName="source-row-input recording-name-input"
              value={value}
              options={material || assignment ? attachable : []}
              onChange={setName}
              autoFocus
              placeholder={suggestion}
              ariaLabel={
                assignment ? t`Assignment` : material ? t`Attach material to` : t`Lecture name`
              }
              // A suggestion input follows the UI direction so its text aligns with the list (I18N.md).
              dir={material || assignment ? undefined : 'auto'}
            />
          </div>
          {fileCount > 0 && (
            <span className="recording-material-count">
              <Plural value={fileCount} one="# file" other="# files" />
            </span>
          )}
          {materialCount > 0 && (
            <span className="recording-material-count">
              <Plural value={materialCount} one="# material" other="# materials" />
            </span>
          )}
          <button type="button" className="btn btn--secondary" onClick={() => setOpen(false)}>
            <Trans context="close the target editor">Done</Trans>
          </button>
        </div>
      )}

      {typeReason && (
        <div className="recording-done-note">
          <Icon icon="warning" />
          {typeReason}
        </div>
      )}

      {assignmentDone && (
        <div className="recording-done-note">
          <Icon icon="warning" />
          <Trans>You've finished this assignment.</Trans>
        </div>
      )}

      {alsoIn.length > 0 && (
        <div className="recording-also-in">
          <Trans>Also in {alsoInNames}</Trans>
        </div>
      )}

      <RecordingJobList
        jobs={jobs}
        split={split}
        retryingId={retryingId}
        lockedTitle={lockedTitle}
        onClipAction={onClipAction}
      />

      {confirm && (
        <ConfirmModal
          message={confirm.message}
          onConfirm={() => {
            const run = confirm.run
            setConfirm(null)
            run()
          }}
          onCancel={() => setConfirm(null)}
          // A Yes replays a Moodle download, so it waits out the lock like the button that opened it.
          confirmLocked={lockedTitle}
        />
      )}

      {passcode && <PasscodePrompt {...passcode} submitLocked={lockedTitle} />}
    </div>
  )
})

export default RecordingRow
