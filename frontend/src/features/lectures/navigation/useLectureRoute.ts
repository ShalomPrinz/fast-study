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
    materials,
    summaryMaterials,
    transcribePartial,
    removed,
    done,
    figuresPending,
    sourceAudio,
    sourceIsAudio,
  } = useMemo(() => {
    if (!course || !lecture)
      return {
        files: null,
        materials: [],
        summaryMaterials: null,
        transcribePartial: null,
        removed: [],
        done: false,
        figuresPending: false,
        sourceAudio: null,
        sourceIsAudio: false,
      }
    const found = findLecture(courses, course, lecture, kind)
    return {
      files: found?.files ?? null,
      materials: found?.materials ?? [],
      summaryMaterials: found?.summaryMaterials ?? null,
      transcribePartial: found?.transcribePartial ?? null,
      removed: found?.removed ?? [],
      done: found?.done ?? false,
      figuresPending: found?.figuresPending ?? false,
      sourceAudio: found?.sourceAudio ?? null,
      sourceIsAudio: found?.sourceIsAudio ?? false,
    }
  }, [courses, course, lecture, kind])

  return {
    course,
    lecture,
    kind,
    files,
    materials,
    summaryMaterials,
    transcribePartial,
    removed,
    done,
    figuresPending,
    sourceAudio,
    sourceIsAudio,
  }
}
