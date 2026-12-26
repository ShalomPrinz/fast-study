import type { ReactNode } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { LibraryLecture } from '@/services/library'

interface Props {
  lecture: LibraryLecture
  onOpen(): void
  // At the row's end while the summary opens.
  children?: ReactNode
  // A search result's: the name with its matches marked, and the text found, on a line of its own.
  name?: ReactNode
  snippet?: ReactNode
}

// A lecture's name, which opens its summary; until there is a PDF to show it says so and stays disabled.
export default function LectureButton({ lecture, onOpen, children, name, snippet }: Props) {
  const { t } = useLingui()
  return (
    <button
      type="button"
      className={snippet ? 'lecture lecture--found' : 'lecture'}
      disabled={!lecture.pdf}
      title={lecture.pdf ? undefined : lecture.hasSummary ? t`No PDF yet` : t`No summary yet`}
      onClick={onOpen}
    >
      <span className="lecture__name">{name ?? lecture.name}</span>
      {lecture.pdf ? (
        children
      ) : (
        <span className="lecture__meta">
          {lecture.hasSummary ? <Trans>No PDF yet</Trans> : <Trans>No summary yet</Trans>}
        </span>
      )}
      {snippet && (
        <span className="lecture__snippet" dir="auto">
          {snippet}
        </span>
      )}
    </button>
  )
}
