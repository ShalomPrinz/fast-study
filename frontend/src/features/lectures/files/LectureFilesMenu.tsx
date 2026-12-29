import { useLingui } from '@lingui/react/macro'
import { useNavigate } from 'react-router-dom'
import { prefillAddFiles } from '@/features/downloads/manual/prefillAddFiles'
import { canReveal, openLectureFile, revealLectureFile } from '@/services/open'
import Icon from '@/shared/components/Icon'
import OverflowMenu, { type OverflowAction } from '@/shared/components/OverflowMenu'
import { ROUTES } from '@/shared/utils/routes'
import { kindQuery } from '@/shared/utils/url'
import type { FileStatus, Kind, SourceAudio } from '@/types'
import { openableFiles } from './openableFiles'
import '@/styles/button.css'
import './LectureFilesMenu.css'

interface Props {
  course: string
  lecture: string
  kind: Kind
  files: FileStatus
  sourceAudio: SourceAudio | null
}

// The lecture header's "Open files" menu: what is on disk, then editing the summary and adding files.
export default function LectureFilesMenu({ course, lecture, kind, files, sourceAudio }: Props) {
  const { t } = useLingui()
  const navigate = useNavigate()
  const { video, audio, transcript, folder } = openableFiles(files, sourceAudio)
  const open = (name: string) => void openLectureFile(course, lecture, name, kind)

  const fileActions: OverflowAction[] = []
  if (video)
    fileActions.push({
      label: t`Video`,
      icon: 'nav-lectures',
      className: 'lecture-files-video',
      onClick: () => open(video),
    })
  if (audio)
    fileActions.push({
      label: t`Audio`,
      icon: 'audio',
      className: 'lecture-files-audio',
      onClick: () => open(audio),
    })
  if (transcript)
    fileActions.push({
      label: t`Transcript`,
      icon: 'document',
      className: 'lecture-files-transcript',
      onClick: () => open(transcript),
    })
  if (folder && canReveal())
    fileActions.push({
      label: t`Show in folder`,
      icon: 'folder',
      className: 'lecture-files-reveal',
      onClick: () => void revealLectureFile(course, lecture, folder, kind),
    })

  const lectureActions: OverflowAction[] = []
  if (files['summary.md'].exists)
    lectureActions.push({
      label: t`Edit summary`,
      icon: 'edit',
      className: 'lecture-files-edit',
      onClick: () => navigate({ pathname: 'edit', search: kindQuery(kind) }),
    })
  lectureActions.push({
    label: t`Add files…`,
    icon: 'plus',
    className: 'lecture-files-add',
    onClick: () => {
      prefillAddFiles(course, lecture, kind)
      navigate(ROUTES.downloads)
    },
  })

  // The line between the two groups, only where there are two.
  if (fileActions.length > 0) lectureActions[0].divided = true

  return (
    <div className="lecture-files-menu">
      <OverflowMenu
        className="btn btn--ghost lecture-files-btn"
        trigger={
          <>
            {t`Open files`}
            <Icon icon="chevron-down" />
          </>
        }
        actions={[...fileActions, ...lectureActions]}
      />
    </div>
  )
}
