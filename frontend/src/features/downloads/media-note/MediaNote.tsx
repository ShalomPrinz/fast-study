import { useLingui } from '@lingui/react/macro'
import { Link } from 'react-router-dom'
import Icon from '@/shared/components/Icon'
import { useAutoRun } from '@/shared/contexts/SettingsContext'
import { ROUTES } from '@/shared/utils/routes'
import type { Media } from '@/services/autoDownloader'
import { mediaNote, noteLinksSettings } from './noteKind'
import type { MediaNote as Note } from './noteKind'
import './MediaNote.css'

// The hint under the media cards: what the chosen side holds and what downloading one sets off.
// `ghost` paints the sentence as a skeleton bar (link as plain text), so a loading panel wraps exactly as the real one.
export default function MediaNote({ media, ghost }: { media: Media; ghost?: boolean }) {
  const { t } = useLingui()
  const note = mediaNote(media, useAutoRun())
  const text: Record<Note, string> = {
    'video-full': t`Recordings. Downloading one starts its full summary right away.`,
    'video-audio': t`Recordings. Downloading one extracts its audio right away; you start the summary.`,
    'video-off': t`Recordings. Downloading one starts nothing; you run the summary yourself.`,
    audio: t`Audio recordings. Each becomes a lecture's source, like a video, and replaces any source the lecture already holds.`,
    material: t`Files you can attach to any lecture or recitation. They wait until its recording is downloaded or you run the summary.`,
    assignment: t`The course's assignments. Each assignment can take several files.`,
    unknown: t`The site doesn't say what these files are. Only videos and audio can be downloaded from here, known only after download.`,
  }
  return (
    <p className="media-note" aria-hidden={ghost || undefined}>
      <Icon icon="info" />
      <span className={ghost ? 'sk-shape sk-ghost' : undefined}>
        {text[note]}
        {noteLinksSettings(note) && (
          <>
            {' '}
            {ghost ? (
              t`Change in Settings`
            ) : (
              <Link to={ROUTES.settings}>{t`Change in Settings`}</Link>
            )}
          </>
        )}
      </span>
    </p>
  )
}
