import { Trans } from '@lingui/react/macro'
import type { StudyChoice } from '@/services/studyChoice'
import { CopyIcon, ShareIcon, SiteIcon, SparkleIcon } from './icons'

// The one-tap button's icon and words, which say what its tap does for each kind of choice.
export default function StudyAgain({ choice, done }: { choice: StudyChoice; done: boolean }) {
  if (choice.kind === 'copy') {
    return (
      <>
        <CopyIcon />
        {done ? <Trans>Copied</Trans> : <Trans>Copy for AI</Trans>}
      </>
    )
  }
  const { name } = choice
  if (choice.kind === 'site') {
    return (
      <>
        <SiteIcon />
        <Trans>Copy and open the {name} site</Trans>
      </>
    )
  }
  if (choice.kind === 'ai_app') {
    return (
      <>
        <SparkleIcon />
        <Trans>Study with {name}</Trans>
      </>
    )
  }
  return (
    <>
      <ShareIcon />
      <Trans>Send the file to {name}</Trans>
    </>
  )
}
