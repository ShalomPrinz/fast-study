import { memo, useMemo } from 'react'
import { Trans } from '@lingui/react/macro'
import { textPath, type LibraryCourse, type LibraryLecture } from '@/services/library'
import { searchLibrary, type Marked } from '@/services/search'
import type { Corpus } from '@/services/summaryCorpus'
import LectureButton from './LectureButton'

interface Props {
  courses: LibraryCourse[]
  corpus: Corpus
  query: string
  onOpen(lecture: LibraryLecture): void
  onRetry(): void
}

const marked = (text: Marked) =>
  text.map((piece, i) => (i % 2 === 1 ? <mark key={i}>{piece}</mark> : piece))

// What the search found, in place of Home's cards. Memoized, so a keystroke does not draw the list
// again before its own results are in.
export default memo(function SearchResults({ courses, corpus, query, onOpen, onRetry }: Props) {
  const { status, texts } = corpus
  const found = useMemo(
    () => searchLibrary(courses, (path) => texts.get(path), query),
    [courses, texts, query],
  )
  return (
    <>
      <div className="search-status" role="status">
        {status === 'loading' && (
          <p className="screen__hint">
            <Trans>Searching…</Trans>
          </p>
        )}
        {status === 'ready' && found.length === 0 && (
          <p className="screen__lead">
            <Trans>Nothing found</Trans>
          </p>
        )}
        {status === 'outdated' && (
          <p className="screen__hint">
            <Trans>Update FastStudy on the computer to search inside summaries</Trans>
          </p>
        )}
        {status === 'failed' && (
          <>
            <p className="screen__hint">
              <Trans>Some summaries couldn't be searched</Trans>
            </p>
            <button type="button" className="button" onClick={onRetry}>
              <Trans>Try again</Trans>
            </button>
          </>
        )}
      </div>
      {found.map(({ name, lectures }) => (
        <section key={name} className="course current">
          <h2 className="current__course">{name}</h2>
          {lectures.map((result) => (
            <LectureButton
              key={textPath(result.lecture)}
              lecture={result.lecture}
              onOpen={() => onOpen(result.lecture)}
              name={marked(result.name)}
              snippet={result.snippet && marked(result.snippet)}
            />
          ))}
        </section>
      ))}
    </>
  )
})
