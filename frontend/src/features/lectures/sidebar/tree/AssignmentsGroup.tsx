import { trackProgress } from '@/features/lectures/study/studyProgress'
import { foldTrack } from './foldTrack'
import { Trans } from '@lingui/react/macro'
import { useMatch } from 'react-router-dom'
import { ROUTES, routeParam } from '@/shared/utils/routes'
import { useCourseGroup } from './CourseGroupContext'
import TreeProgress from './TreeProgress'
import StudiedSummaryRow from './StudiedSummaryRow'
import AssignmentItem from './AssignmentItem'
import PlaceholderLectureItem from './PlaceholderLectureItem'
import { useCourseJobs } from '@/shared/contexts/DownloadJobsContext'
import { placeholderJobs } from '@/features/downloads/jobs/placeholders'
import '@/styles/sidebar-tree.css'
import './RecitationsGroup.css'

// The course's assignments, apart from its lectures whatever `lectures_only` says; with none listed
// and none downloading there is no group, since nothing adds one by hand.
export default function AssignmentsGroup() {
  const { course, studied, expanded } = useCourseGroup()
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
            <AssignmentItem
              key={row.item.name}
              name={row.item.name}
              done={row.item.done}
              mark={progress.current?.name === row.item.name ? 'current' : 'todo'}
              timeline={row.timeline}
              open={open === row.item.name}
            />
          ),
        )}
        {pending.map((job, i) => (
          <PlaceholderLectureItem key={job.lecture} job={job} timeline={pendingTimelines[i]} />
        ))}
      </ul>
    </li>
  )
}
