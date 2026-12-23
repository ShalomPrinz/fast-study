import { useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { Connection } from '@/services/connection'
import { AI_SITES, copyText, shareText, studyText, type HandOver } from '@/services/handOver'
import type { LibraryLecture } from '@/services/library'
import { summaryText } from '@/services/summaryText'
import HandOverNotice from './HandOverNotice'
import { ShareIcon } from './icons'

interface Props {
  // Read at each hand-over, so the desktop coming or going leaves the screen as it is.
  connection: Connection
  lecture: LibraryLecture
  onBack(): void
}

// A summary's Study with AI: share it to an app, or copy it and open an AI's site.
export default function StudyScreen({ connection, lecture, onBack }: Props) {
  const { t } = useLingui()
  const [outcome, setOutcome] = useState<HandOver | 'busy' | null>(null)
  const busy = outcome === 'busy'
  const wait = busy ? t`Preparing the summary…` : undefined

  const text = async () => {
    const prompt = t`Below is the summary of a lecture I want to study in depth. When I ask about the lecture, answer from the summary and expand where it helps.

If I haven't asked anything yet, reply with a single sentence — "What do you want to learn first?" — followed by a numbered list of 4–6 topics from the lecture to choose from.`
    return studyText(prompt, lecture, await summaryText(connection.gateway(), lecture))
  }

  const run = async (handOver: Promise<HandOver>) => {
    setOutcome('busy')
    setOutcome(await handOver)
  }

  return (
    <section className="screen screen--study">
      <div className="summary-head">
        <button type="button" className="button button--back" onClick={onBack}>
          <Trans>Back</Trans>
        </button>
        <div>
          <h2 className="screen__title">
            <Trans>Study with AI</Trans>
          </h2>
          <p className="screen__hint">{lecture.name}</p>
        </div>
      </div>

      <button
        type="button"
        className="button button--primary button--with-icon"
        disabled={busy}
        title={wait}
        onClick={() => void run(shareText(text(), lecture.name))}
      >
        <ShareIcon />
        <Trans>Share to an AI app</Trans>
      </button>
      <p className="screen__hint">
        <Trans>
          Pick your AI app from the list. The summary arrives as an attached file; add your question
          and send.
        </Trans>
      </p>

      <p className="screen__lead">
        <Trans>No app? Use the website:</Trans>
      </p>
      <div className="study__sites">
        {AI_SITES.map(({ name, url }) => (
          <button
            key={url}
            type="button"
            className="button"
            disabled={busy}
            title={wait}
            onClick={() => void run(copyText(text(), url))}
          >
            {name}
          </button>
        ))}
      </div>
      <p className="screen__hint">
        <Trans>We copy the summary and open the chat. Paste it there and send.</Trans>
      </p>

      <HandOverNotice outcome={outcome} />
    </section>
  )
}
