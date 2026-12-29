import { useMemo } from 'react'
import { useParams } from 'react-router-dom'
import { useCourseTreeContext } from '@/shared/contexts/CourseTreeContext'
import { useKindParam } from '@/shared/hooks/useKindParam'
import { findLecture } from '@/shared/utils/courseTree'
import { routeParam } from '@/shared/utils/routes'

export function useLectureRoute() {
  const params = useParams<{ course: string; lecture: string }>()
  const kind = useKindParam()

  const course = routeParam(params.course)
  const lecture = routeParam(params.lecture)

  const { courses } = useCourseTreeContext()

  const {
    files,
    sourceAudio,
    materials,
    summaryMaterials,
    transcribePartial,
    removed,
    done,
    figuresPending,
    progress,
  } = useMemo(() => {
    if (!course || !lecture)
      return {
        files: null,
        sourceAudio: null,
        materials: [],
        summaryMaterials: null,
        transcribePartial: null,
        removed: [],
        done: false,
        figuresPending: false,
        progress: null,
      }
    const found = findLecture(courses, course, lecture, kind)
    return {
      files: found?.files ?? null,
      sourceAudio: found?.sourceAudio ?? null,
      materials: found?.materials ?? [],
      summaryMaterials: found?.summaryMaterials ?? null,
      transcribePartial: found?.transcribePartial ?? null,
      removed: found?.removed ?? [],
      done: found?.done ?? false,
      figuresPending: found?.figuresPending ?? false,
      progress: found?.progress ?? null,
    }
  }, [courses, course, lecture, kind])

  return {
    course,
    lecture,
    kind,
    files,
    sourceAudio,
    materials,
    summaryMaterials,
    transcribePartial,
    removed,
    done,
    figuresPending,
    progress,
  }
}
