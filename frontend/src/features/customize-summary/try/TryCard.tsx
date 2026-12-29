import { useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { Selected } from '@/types'
import { useCourseTreeContext } from '@/shared/contexts/CourseTreeContext'
import { findLecture } from '@/shared/utils/courseTree'
import { inFlightKey } from '@/shared/utils/inFlightKey'
import { readLastLecture } from '@/shared/utils/lastLecture'
import EmptyCard from '@/shared/components/EmptyCard'
import Select from '@/shared/components/Select'
import CardHead from '@/features/customize-summary/CardHead'
import TryRun from './TryRun'
import { isCustomized } from '@/features/customize-summary/promptEdits'
import type { Scope } from '@/features/customize-summary/promptStore'
import { pickLecture, tryOptions } from './tryLecture'
import { usePromptScope } from '@/features/customize-summary/usePrompt'
import '@/styles/settings-form.css'
import './TryCard.css'

// The lecture last chosen here, for the session: coming back shows its test summary, still running or done.
let chosen: Selected | null = null

const valueOf = (kind: string, name: string) => `${kind}:${name}`

// A test summary of one lecture under these settings, beside the summary it already has.
export default function TryCard({ scope }: { scope: Scope }) {
  const { t } = useLingui()
  const { courses } = useCourseTreeContext()
  const [picked, setPicked] = useState(chosen)
  const target = pickLecture(courses, scope, [picked, readLastLecture()])
  const inCourse = usePromptScope(target?.course ?? scope)

  function pick(next: Selected | null) {
    chosen = next
    setPicked(next)
  }

  const lecture = target && findLecture(courses, target.course, target.lecture, target.kind)
  const course = target && courses.find((c) => c.name === target.course)
  const offered = course ? tryOptions(course) : []
  const firstRecitation = offered.findIndex((l) => l.kind === 'recitation')

  return (
    <section
      className="settings-section customize-card try-card"
      id="customize-try"
      aria-labelledby="customize-try-title"
    >
      <div className="try-head">
        <CardHead id="customize-try-title" title={<Trans>Try it on one lecture</Trans>} />
        <p className="settings-hint">
          <Trans>The current summary stays as it is until you choose to replace it.</Trans>
        </p>
      </div>
      {target && lecture ? (
        <>
          <div className="try-pickers">
            {scope === null && (
              <Select
                id="try-course"
                label={t`Course`}
                value={target.course}
                onChange={(name) => pick(pickLecture(courses, name, []))}
                options={courses
                  .filter((c) => tryOptions(c).length > 0)
                  .map((c) => ({ value: c.name, label: c.name }))}
              />
            )}
            <Select
              id="try-lecture"
              label={t`Lecture`}
              value={valueOf(target.kind, target.lecture)}
              onChange={(value) => {
                const next = offered.find((l) => valueOf(l.kind, l.name) === value)
                if (next) pick({ course: target.course, lecture: next.name, kind: next.kind })
              }}
              options={offered.map((l, i) => ({
                value: valueOf(l.kind, l.name),
                label: l.name,
                dividerBefore: !course?.lectures_only && i > 0 && i === firstRecitation,
              }))}
            />
          </div>
          {scope === null && isCustomized(inCourse.stored) && (
            <p className="settings-hint try-course-own">
              <Trans>This course has settings of its own, and the test includes them.</Trans>
            </p>
          )}
          <TryRun
            key={inFlightKey(target.course, target.lecture, target.kind)}
            target={target}
            lecture={lecture}
            // What was offered becomes the choice once it is tried, or a later default would hide its result.
            onStart={() => pick(target)}
          />
        </>
      ) : (
        <EmptyCard icon="lecture" compact>
          {scope === null ? (
            <Trans>No lecture has a transcript or materials to summarize yet.</Trans>
          ) : (
            <Trans>No lecture in this course has a transcript or materials to summarize yet.</Trans>
          )}
        </EmptyCard>
      )}
    </section>
  )
}
