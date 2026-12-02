import { useCourseGroup } from './CourseGroupContext'
import { useLectureListKind } from './LectureListContext'
import LectureItem from './LectureItem'
import PlaceholderLectureItem from './PlaceholderLectureItem'
import { useCourseJobs } from '@/shared/contexts/DownloadJobsContext'
import { placeholderJobs } from '@/features/downloads/jobs/placeholders'
import { lectureTrack, recitationTrack } from '@/shared/utils/courseTree'
import { foldTrack } from './foldTrack'
import StudiedSummaryRow from './StudiedSummaryRow'

export default function LectureList() {
  const { course, studied, expanded } = useCourseGroup()
  const kind = useLectureListKind()
  // A lectures-only course's lecture list holds its recitations too, each keeping its own kind.
  const items = kind === 'recitation' ? recitationTrack(course) : lectureTrack(course)
  const jobs = useCourseJobs(course.name)
  const pending = placeholderJobs(jobs, course.name, course, kind)

  const { rows, pending: pendingTimelines } = foldTrack(
    items,
    studied,
    expanded.has(kind),
    pending.length,
  )

  return (
    <>
      {rows.map((row) =>
        row.type === 'summary' ? (
          <StudiedSummaryRow
            key="studied-summary"
            track={kind}
            folded={row.folded}
            timeline={row.timeline}
          />
        ) : (
          <LectureItem
            key={`${row.item.kind}::${row.item.name}`}
            lecture={row.item}
            timeline={row.timeline}
          />
        ),
      )}
      {pending.map((job, i) => (
        <PlaceholderLectureItem
          key={`${job.kind}::${job.lecture}`}
          job={job}
          timeline={pendingTimelines[i]}
        />
      ))}
    </>
  )
}
