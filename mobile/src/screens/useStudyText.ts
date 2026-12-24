import { useLingui } from '@lingui/react/macro'
import type { Connection } from '@/services/connection'
import { studyText } from '@/services/handOver'
import type { LibraryLecture } from '@/services/library'
import { summaryText } from '@/services/summaryText'

// Builds the text an AI gets: the study prompt, in the app's language, and the lecture's summary.
export function useStudyText(connection: Connection, lecture: LibraryLecture) {
  const { t } = useLingui()
  return async () => {
    const prompt = t`Below is the summary of a lecture I want to study in depth. When I ask about the lecture, answer from the summary and expand where it helps.

If I haven't asked anything yet, reply with a single sentence — "What do you want to learn first?" — followed by a numbered list of 4–6 topics from the lecture to choose from.`
    return studyText(prompt, lecture, await summaryText(connection.gateway(), lecture))
  }
}
