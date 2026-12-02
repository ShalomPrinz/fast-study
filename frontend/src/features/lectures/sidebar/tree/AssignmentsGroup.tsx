import Icon from '@/shared/components/Icon'
import { trackProgress } from '@/features/lectures/study/studyProgress'
import { foldTrack } from './foldTrack'
import { Trans } from '@lingui/react/macro'
import { useMatch, useNavigate } from 'react-router-dom'
import { ROUTES, routeParam } from '@/shared/utils/routes'
import { assignmentRoute } from '@/shared/utils/url'
import { useCourseGroup } from './CourseGroupContext'
import TreeProgress from './TreeProgress'
import StudiedSummaryRow from './StudiedSummaryRow'
import PlaceholderLectureItem from './PlaceholderLectureItem'
import { useCourseJobs } from '@/shared/contexts/DownloadJobsContext'
import { placeholderJobs } from '@/features/downloads/jobs/placeholders'
import '@/styles/sidebar-tree.css'
import './RecitationsGroup.css'

// The course's assignments, apart from its lectures whatever `lectures_only` says; with none listed
// and none downloading there is no group, since nothing adds one by hand.
export default function AssignmentsGroup() {
  const { course, studied, expanded } = useCourseGroup()
  const navigate = useNavigate()
  const match = useMatch(ROUTES.assignment)
  const open =
    match && routeParam(match.params.course) === course.name
      ? routeParam(match.params.assignment)
      : null
  const jobs = useCourseJobs(course.name)
  const pending = placeholderJobs(jobs, course.name, course, 'assignment')

  if (!course.assignments.length && !pending.length) return null
  const progress = trackProgress(course.assignments)
  const { rows, pending: pendingTimelines } = foldTrack(
    course.assignments.map((a) => ({ ...a, kind: 'assignment' as const })),
    studied,
    expanded.has('assignment'),
    pending.length,
  )

  return (
    <li className="recitations-group recitations-group--assignment">
      <div className="recitations-header">
        <span className="recitations-title" dir="auto">
          <Trans>Assignments</Trans>
        </span>
      </div>
      {progress.total > 0 && (
        <div className="course-head-sub">
          <Trans>
            {progress.done} of {progress.total} studied
          </Trans>
        </div>
      )}
      <TreeProgress kind="assignment" done={progress.done} total={progress.total} />
      <ul className="lecture-list recitation-list">
        {rows.map((row) =>
          row.type === 'summary' ? (
            <StudiedSummaryRow
              key="studied-summary"
              track="assignment"
              folded={row.folded}
              timeline={row.timeline}
            />
          ) : (
            <li key={row.item.name} className={row.timeline}>
              <button
                className={`lecture-btn${open === row.item.name ? ' selected' : ''}`}
                data-testid="assignment"
                data-course={course.name}
                data-assignment={row.item.name}
                onClick={() => navigate(assignmentRoute(course.name, row.item.name))}
              >
                <span
                  className={`lecture-mark lecture-mark--${row.item.done ? 'done' : progress.current?.name === row.item.name ? 'current' : 'todo'}`}
                >
                  {row.item.done ? <Icon icon="check" /> : null}
                </span>
                <span className="lecture-name" dir="auto">
                  {row.item.name}
                </span>
              </button>
            </li>
          ),
        )}
        {pending.map((job, i) => (
          <PlaceholderLectureItem key={job.lecture} job={job} timeline={pendingTimelines[i]} />
        ))}
      </ul>
    </li>
  )
}
