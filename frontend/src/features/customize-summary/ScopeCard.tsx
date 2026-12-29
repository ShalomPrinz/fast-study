import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Trans, useLingui } from '@lingui/react/macro'
import ConfirmModal from '@/shared/components/ConfirmModal'
import Select from '@/shared/components/Select'
import { useCourseTreeContext } from '@/shared/contexts/CourseTreeContext'
import { lastLectureCourse, readLastLecture } from '@/shared/utils/lastLecture'
import { customizeSummaryRoute } from '@/shared/utils/url'
import CardHead from './CardHead'
import ChoiceTiles from './ChoiceTiles'
import type { Scope } from './promptStore'
import { promptStore } from './usePrompt'
import '@/styles/settings-form.css'
import '@/styles/text-btn.css'
import './ScopeCard.css'

// Whose settings the page shows: all courses', or one's, with the way back for a course that changed some.
export default function ScopeCard({
  scope,
  hasOwn,
}: {
  scope: Scope
  // The course has settings of its own.
  hasOwn: boolean
}) {
  const { t } = useLingui()
  const navigate = useNavigate()
  const { courses } = useCourseTreeContext()
  const [confirming, setConfirming] = useState(false)
  // The question is about one course, so another one, by the window's Back too, takes it down.
  useEffect(() => setConfirming(false), [scope])
  const go = (course: Scope) => navigate(customizeSummaryRoute(course))
  const isolated = `\u2068${scope}\u2069`

  return (
    <section className="settings-section customize-card" id="customize-scope">
      <CardHead
        id="customize-scope-title"
        title={<Trans>What do these settings apply to?</Trans>}
      />
      <ChoiceTiles
        name="summary-scope"
        labelledBy="customize-scope-title"
        value={scope === null ? 'all' : 'course'}
        tiles={[
          { value: 'all', name: t`All courses` },
          {
            value: 'course',
            name: t`One course`,
            disabled: !courses.length && t`No courses yet.`,
          },
        ]}
        onChange={(value) =>
          go(value === 'all' ? null : (lastLectureCourse(courses, readLastLecture())?.name ?? null))
        }
      />
      {scope !== null && (
        <div className="settings-field">
          <Select
            id="customize-course"
            label={t`Course`}
            value={scope}
            options={courses.map((c) => ({ value: c.name, label: c.name }))}
            onChange={go}
          />
          <p className="settings-hint scope-follows">
            <Trans>The course follows the general settings, except for what you change here.</Trans>
            {hasOwn && (
              <button
                type="button"
                className="text-btn scope-back"
                onClick={() => setConfirming(true)}
              >
                <Trans>Back to the general settings</Trans>
              </button>
            )}
          </p>
        </div>
      )}
      {scope !== null && confirming && (
        <ConfirmModal
          message={t`Return ${isolated} to the general settings?`}
          warning={t`The changes and sections made for this course will be deleted. Summaries already made stay as they are.`}
          confirmLabel={t`Back to the general settings`}
          cancelLabel={t`Cancel`}
          danger
          onConfirm={() => {
            setConfirming(false)
            promptStore.clear(scope)
          }}
          onCancel={() => setConfirming(false)}
        />
      )}
    </section>
  )
}
