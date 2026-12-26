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
import type { LibraryCourse, LibraryLecture } from '@/services/library'
import { withSavedCopies } from '@/services/offline'
import { useCorpus, type SummaryCorpus } from '@/services/summaryCorpus'
import LectureButton from './LectureButton'
import SearchResults from './SearchResults'
import SearchRow from './SearchRow'
import { CheckIcon, ForwardIcon } from './icons'
import { usePhoneCopies } from './usePhoneCopies'
import { TreeWait, useTree } from './useTree'

interface Props {
  connection: Connection
  marks: DoneMarks
  corpus: SummaryCorpus
  query: string
  onQuery(query: string): void
  // Another screen shows in its place, and gives it back as it was left.
  covered: boolean
  onOpen(lecture: LibraryLecture): void
}

// Every screen scrolls the same window, so a covered one gets its position back once it shows again.
function useKeptScroll(covered: boolean) {
  const top = useRef(0)
  useLayoutEffect(() => {
    if (covered) return
    window.scrollTo(0, top.current)
    const note = () => {
      top.current = window.scrollY
    }
    window.addEventListener('scroll', note)
    return () => window.removeEventListener('scroll', note)
  }, [covered])
}

// One course: its current lecture and its current recitation, or a line that says all are done.
function CourseCard({
  course,
  marks,
  onOpen,
}: { course: LibraryCourse } & Pick<Props, 'marks' | 'onOpen'>) {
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
    <section className="course current">
      <h2 className="current__course">{course.name}</h2>
      {course.lectures.length === 0 && course.recitations.length === 0 && (
        <p className="screen__hint">
          <Trans>No lectures yet</Trans>
        </p>
      )}
      {row(course.lectures, <Trans>All lectures done</Trans>)}
      {row(course.recitations, <Trans>All recitations done</Trans>)}
    </section>
  )
}

// Where the user is in each course, one tap from its summary; what the search row finds takes its place.
export default function HomeScreen({
  connection,
  marks,
  corpus,
  query,
  onQuery,
  covered,
  onOpen,
}: Props) {
  const { tree, reload } = useTree(connection, marks)
  // Never waited for, as on Lectures.
  const copies = usePhoneCopies()
  const courses = useMemo(
    () => (Array.isArray(tree) && copies ? withSavedCopies(tree, copies) : tree),
    [tree, copies],
  )
  useKeptScroll(covered)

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

  return (
    <section className="screen" hidden={covered}>
      {!(Array.isArray(courses) && courses.length === 0) && (
        <SearchRow query={query} onQuery={onQuery} onFocus={() => setSearched(true)} />
      )}
      {!Array.isArray(courses) ? (
        <TreeWait failed={courses === 'failed'} onRetry={() => void reload()} />
      ) : courses.length === 0 ? (
        <p className="screen__lead">
          <Trans>No courses on the computer yet</Trans>
        </p>
      ) : words !== '' ? (
        <SearchResults
          courses={courses}
          corpus={summaries}
          query={words}
          onOpen={onOpen}
          onRetry={readSummaries}
        />
      ) : (
        courses.map((course) => (
          <CourseCard key={course.name} course={course} marks={marks} onOpen={onOpen} />
        ))
      )}
    </section>
  )
}
