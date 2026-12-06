import { useState } from 'react'
import { Plural, Trans, useLingui } from '@lingui/react/macro'
import EmptyCard from '@/shared/components/EmptyCard'
import type { Course } from '@/types'
import { filterCourses, sortCourses } from './courseList'
import '@/styles/button.css'
import '@/styles/source-row.css'
import '@/features/downloads/recordings/RecordingsSkeleton.css'
import './CourseHome.css'

interface Props {
  courses: readonly Course[]
  loaded: boolean
  onPick: (name: string) => void
  onAdd: () => void
}

// The University body while no course is chosen: every course as a card; a click picks it like the combobox.
export default function CourseHome({ courses, loaded, onPick, onAdd }: Props) {
  const { t } = useLingui()
  const [query, setQuery] = useState('')

  if (!loaded) {
    return (
      <div className="course-home" aria-busy="true">
        <div className="course-home-grid">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="course-home-card course-home-card--skeleton sk-shape" />
          ))}
        </div>
      </div>
    )
  }

  const addButton = (
    <button className="btn btn--primary" onClick={onAdd}>
      {t`+ Add course`}
    </button>
  )

  if (courses.length === 0) {
    return (
      <div className="course-home course-home--empty">
        <EmptyCard icon="graduation-cap" action={addButton}>
          <Trans>No courses yet</Trans>
        </EmptyCard>
      </div>
    )
  }

  const shown = sortCourses(filterCourses(courses, query))

  return (
    <div className="course-home">
      <h2 className="course-home-heading">
        <Trans>Pick a course to see its recordings</Trans>
      </h2>
      <div className="course-home-bar">
        <input
          type="text"
          className="source-row-input course-home-filter"
          value={query}
          placeholder={t`Filter courses…`}
          aria-label={t`Filter courses…`}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button className="btn btn--ghost" onClick={onAdd}>
          {t`+ Add course`}
        </button>
      </div>
      {shown.length === 0 ? (
        <EmptyCard icon="search">
          <Trans>No course matches this filter.</Trans>
        </EmptyCard>
      ) : (
        <div className="course-home-grid">
          {shown.map((c) => (
            <button
              key={c.name}
              className={`course-home-card${c.source_url ? '' : ' course-home-card--bare'}`}
              onClick={() => onPick(c.name)}
            >
              <span className="course-home-name" dir="auto">
                {c.name}
              </span>
              {c.source_url ? <Counts course={c} /> : <NoSource />}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function Counts({ course }: { course: Course }) {
  const l = course.lectures.length
  const r = course.recitations.length
  if (!l && !r) return null
  return (
    <span className="course-home-meta">
      {l > 0 && <Plural value={l} one="# lecture" other="# lectures" />}
      {l > 0 && r > 0 && ' · '}
      {r > 0 && <Plural value={r} one="# recitation" other="# recitations" />}
    </span>
  )
}

function NoSource() {
  return (
    <>
      <span className="course-home-meta">
        <Trans>No Moodle source yet</Trans>
      </span>
      <span className="course-home-set">
        <Trans>Set source →</Trans>
      </span>
    </>
  )
}
