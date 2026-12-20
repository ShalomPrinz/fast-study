import Tooltip from '@/shared/components/Tooltip'
import { useState } from 'react'
import { useLingui } from '@lingui/react/macro'
import { toast } from '@/services/toaster'
import { useLectureRename } from '@/features/lectures/rename/useLectureRename'
import { useSelection } from '@/features/lectures/navigation/useSelection'
import { useCourseTreeContext } from '@/shared/contexts/CourseTreeContext'
import {
  findLecture,
  lectureTrack,
  recitationTrack,
  type TrackItem,
} from '@/shared/utils/courseTree'
import { useRunnerStatus } from '@/shared/contexts/RunnerStatusContext'
import { isLectureRunning } from '@/features/lectures/rename/renameLock'
import { holdsFile } from '@/shared/utils/lectureProgress'
import { trackProgress } from '@/features/lectures/study/studyProgress'
import Icon from '@/shared/components/Icon'
import InlineEditInput from '@/features/lectures/inline-edit/InlineEditInput'
import { isSourceFile } from '@/shared/utils/sources'
import { usePendingUpload } from '@/features/lectures/sidebar/PendingUploadModal'
import { useCourseGroup } from './CourseGroupContext'
import { useLectureListKind } from './LectureListContext'
import '@/styles/spinner.css'
import '@/styles/sidebar-tree.css'

export default function LectureItem({
  lecture,
  timeline = '',
}: {
  lecture: TrackItem
  timeline?: string
}) {
  const { t } = useLingui()
  const { course } = useCourseGroup()
  const list = useLectureListKind()
  const { kind } = lecture
  const { selected, onSelect } = useSelection()
  const { courses } = useCourseTreeContext()
  const upload = usePendingUpload()
  const { status } = useRunnerStatus()

  const [dragOver, setDragOver] = useState(false)

  const isSelected =
    selected?.course === course.name &&
    selected?.lecture === lecture.name &&
    selected?.kind === kind

  const rename = useLectureRename(course.name, lecture.name, kind, isSelected)
  // The same set that locks a rename is the one the mark gives way to a spinner or clock for.
  const renameLocked = rename.locked
  const pendingName = rename.pendingName
  // Motion marks the one being worked on; a lecture only waiting in line shows a still clock.
  const running = isLectureRunning(status, course.name, lecture.name, kind)
  const current = trackProgress(
    list === 'recitation' ? recitationTrack(course) : lectureTrack(course),
  ).current
  const mark = lecture.done
    ? 'done'
    : current?.name === lecture.name && current.kind === kind
      ? 'current'
      : 'todo'

  function handleDrop(e: React.DragEvent) {
    e.preventDefault()
    setDragOver(false)
    const file = e.dataTransfer.files[0]
    if (!file) return
    // Same lock as rename: a run on this lecture would finish from the old video over the new one.
    if (renameLocked) {
      toast(
        'error',
        t`Can't replace the video or audio while it's being processed or waiting in line`,
      )
      return
    }
    if (!isSourceFile(file)) {
      toast('error', t`Only video (.mp4) and audio files are allowed`)
      return
    }
    const found = findLecture(courses, course.name, lecture.name, kind)
    // A removed video, or an audio source (even removed), still confirms: the upload wipes the transcript and summary made from it.
    if (found && (holdsFile(found, 'video.mp4') || found.sourceIsAudio)) {
      upload.confirm(course.name, lecture.name, file, kind)
    } else {
      upload.trigger(course.name, lecture.name, file, kind)
    }
  }

  if (rename.renaming) {
    return (
      <li className={timeline}>
        <InlineEditInput
          edit={rename.edit}
          onCommit={rename.actions.commit}
          onCancel={rename.actions.cancel}
        />
      </li>
    )
  }

  return (
    <li className={timeline}>
      <Tooltip
        content={
          renameLocked ? t`Can't rename while it's being processed or waiting in line` : undefined
        }
        placement="inline-end"
      >
        <button
          className={`lecture-btn${isSelected ? ' selected' : ''}${dragOver ? ' drag-over' : ''}`}
          data-testid="lecture"
          data-course={course.name}
          data-lecture={lecture.name}
          data-kind={kind}
          onClick={(e) => {
            if (e.shiftKey) {
              e.preventDefault()
              rename.actions.start()
            } else onSelect(course.name, lecture.name, kind)
          }}
          onDragOver={(e) => {
            e.preventDefault()
            setDragOver(true)
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={handleDrop}
        >
          <span
            className={`lecture-mark lecture-mark--${renameLocked ? (running ? 'busy' : 'queued') : mark}`}
          >
            {renameLocked ? (
              running ? (
                <span className="spinner lecture-mark-spinner" />
              ) : (
                <Icon icon="clock" />
              )
            ) : mark === 'done' ? (
              <Icon icon="check" />
            ) : null}
          </span>
          <span className="lecture-name" dir="auto">
            {pendingName ?? lecture.name}
          </span>
        </button>
      </Tooltip>
    </li>
  )
}
