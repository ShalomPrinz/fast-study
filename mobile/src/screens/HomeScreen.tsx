import {
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { Trans } from '@lingui/react/macro'
import type { Connection } from '@/services/connection'
import { currentOf, useMarks, type DoneMarks } from '@/services/done'
import { courseFirst, lastOpenedCourse } from '@/services/lastOpened'
import type { Spot } from '@/services/bookmarks'
import type { LibraryCourse, LibraryLecture } from '@/services/library'
import { withSavedCopies } from '@/services/offline'
import { useCorpus, type SummaryCorpus } from '@/services/summaryCorpus'
import BookmarkRow from './BookmarkRow'
import CourseScreen from './CourseScreen'
import LectureButton from './LectureButton'
import SearchResults from './SearchResults'
import SearchRow from './SearchRow'
import { CheckIcon, ForwardIcon } from './icons'
import { useKeptScroll } from './useKeptScroll'
import { usePhoneCopies } from './usePhoneCopies'
import { TreeWait, useTree } from './useTree'

interface Props {
  connection: Connection
  marks: DoneMarks
  corpus: SummaryCorpus
  query: string
  onQuery(query: string): void
  // The course whose page is open over Home; null while none is.
  listed: string | null
  onList(course: string | null): void
  // Another screen shows in place of that page or a search, and gives it back as it was left.
  covered: boolean
  onOpen(lecture: LibraryLecture, at?: Spot): void
}

// One course: its bookmarks, lectures' and recitations' in one row, then its current lecture and its current
// recitation, or a line that says all are done, and the way to its page.
function CourseCard({
  course,
  open,
  marks,
  onOpen,
  onList,
}: {
  course: LibraryCourse
  open: boolean
  marks: DoneMarks
  onOpen(lecture: LibraryLecture, at?: Spot): void
  onList(): void
}) {
  const state = useMarks(marks)
  const row = (lectures: LibraryLecture[], allDone: JSX.Element) => {
    if (lectures.length === 0) return null
    const current = currentOf(state, lectures)
    return current ? (
      <LectureButton lecture={current} onOpen={() => onOpen(current)}>
        <ForwardIcon />
      </LectureButton>
    ) : (
      <p className="current__done">
        <CheckIcon />
        {allDone}
      </p>
    )
  }
  return (
    <details className="course current" open={open}>
      <summary className="course__name">
        <span className="course__title">{course.name}</span>
      </summary>
      {course.lectures.length === 0 && course.recitations.length === 0 ? (
        <p className="screen__hint">
          <Trans>No lectures yet</Trans>
        </p>
      ) : (
        <>
          <BookmarkRow lectures={[...course.lectures, ...course.recitations]} onOpen={onOpen} />
          {row(course.lectures, <Trans>All lectures done</Trans>)}
          {row(course.recitations, <Trans>All recitations done</Trans>)}
          <button type="button" className="lecture current__all" onClick={onList}>
            <Trans>All lectures</Trans>
            <ForwardIcon />
          </button>
        </>
      )}
    </details>
  )
}

// Where the user is in each course: the last opened course first and open, the others a tap away. A
// course's page shows over it, and leaves it as it was; what the search row finds takes the cards' place.
export default function HomeScreen({
  connection,
  marks,
  corpus,
  query,
  onQuery,
  listed,
  onList,
  covered,
  onOpen,
}: Props) {
  const { tree, reload } = useTree(connection, marks)
  // Never waited for: the tree shows as it is until the phone's copies are read.
  const copies = usePhoneCopies()
  const courses = useMemo(
    () => (Array.isArray(tree) && copies ? withSavedCopies(tree, copies) : tree),
    [tree, copies],
  )
  // The top card, settled by the first tree Home shows, so a later one never moves or closes it.
  const first = useRef<string | null>(null)
  useKeptScroll(covered || listed !== null)

  const loaded = Array.isArray(tree)
  const listable = (course: LibraryCourse) =>
    course.name === listed && (course.lectures.length > 0 || course.recitations.length > 0)
  // The computer has nothing left to list there; a summary read over the page keeps both until it closes.
  const gone = loaded && !covered && listed !== null && !tree.some(listable)
  // Before the other effects, so the page's history entry goes in one step with that summary's.
  useLayoutEffect(() => {
    if (gone) onList(null)
  }, [gone, onList])

  // The summaries are read for a search only, so from the field's first focus on.
  const [searched, setSearched] = useState(query !== '')
  const summaries = useCorpus(corpus)
  // The computer's own tree: the phone's copies carry no version of a summary's text.
  const readSummaries = useCallback(() => {
    if (Array.isArray(tree)) corpus.load(tree)
  }, [corpus, tree])
  useEffect(() => {
    if (searched) readSummaries()
  }, [searched, readSummaries])
  // Results may lag a keystroke, the field never does.
  const words = useDeferredValue(query).trim()

  const row = <SearchRow query={query} onQuery={onQuery} onFocus={() => setSearched(true)} />
  if (!Array.isArray(courses)) {
    return (
      <section className="screen" hidden={covered}>
        {listed === null && row}
        <TreeWait failed={courses === 'failed'} onRetry={() => void reload()} />
      </section>
    )
  }
  first.current ??= courseFirst(courses, lastOpenedCourse())[0]?.name ?? null
  const page = courses.find((course) => course.name === listed)
  return (
    <>
      <section className="screen" hidden={covered || listed !== null}>
        {courses.length === 0 ? (
          <p className="screen__lead">
            <Trans>No courses on the computer yet</Trans>
          </p>
        ) : (
          row
        )}
        {/* Hidden, not gone, under a search: the cards the user opened are still open after it. */}
        <div className="screen" hidden={words !== ''}>
          <BookmarkRow
            lectures={courses.flatMap((course) => [...course.lectures, ...course.recitations])}
            onOpen={onOpen}
            latest
          />
          {courseFirst(courses, first.current).map((course) => (
            <CourseCard
              key={course.name}
              course={course}
              open={course.name === first.current}
              marks={marks}
              onOpen={onOpen}
              onList={() => onList(course.name)}
            />
          ))}
        </div>
        {words !== '' && courses.length > 0 && (
          <SearchResults
            courses={courses}
            corpus={summaries}
            query={words}
            onOpen={onOpen}
            onRetry={readSummaries}
          />
        )}
      </section>
      {page && (
        <CourseScreen
          course={page}
          marks={marks}
          covered={covered}
          onOpen={onOpen}
          onBack={() => onList(null)}
        />
      )}
    </>
  )
}
