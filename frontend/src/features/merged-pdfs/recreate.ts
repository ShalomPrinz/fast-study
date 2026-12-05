import type { NavigateFunction } from 'react-router-dom'
import type { MergedPdf } from '@/types'
import { mergedNewRoute } from '@/shared/utils/url'
import type { MergedPrefill } from './types'

/** Opens the create page prefilled with this merge's title and parts, in merge order. */
export function recreateMerged(navigate: NavigateFunction, course: string, item: MergedPdf): void {
  const prefill: MergedPrefill = {
    title: item.title,
    parts: item.parts.map(({ name, kind }) => ({ name, kind })),
  }
  navigate(mergedNewRoute(course), { state: prefill })
}
