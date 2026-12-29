import { useEffect, useRef, useState } from 'react'
import { t } from '@lingui/core/macro'
import type { RunError, RunInitResult, Selected, SummaryTry } from '@/types'
import {
  dropSummaryTry,
  fetchSummaryTry,
  replaceWithSummaryTry,
  startSummaryTry,
} from '@/services/backend'
import { fetchSummaryContent } from '@/services/database'
import { toastInitResult } from '@/services/toaster'
import { useRunnerStatus } from '@/shared/contexts/RunnerStatusContext'
import { useNewestRequest } from '@/shared/hooks/useLatestRequest'
import { useNotify } from '@/shared/hooks/useNotify'
import { toastFailure } from '@/shared/utils/failure'
import { replaceState, type ReplaceState } from './tryLecture'
import { promptStore } from '@/features/customize-summary/usePrompt'

export interface TryView {
  // Null until the first answer for this lecture.
  result: SummaryTry | null
  replace: { state: ReplaceState; error: RunError | null }
  // A request is out, so the buttons wait.
  busy: boolean
  start: () => Promise<void>
  take: () => Promise<void>
  drop: () => Promise<void>
}

const BLANK = {
  result: null as SummaryTry | null,
  replacing: false,
  // The lecture's summary was read back and is the try that replaced it.
  stored: false,
  busy: false,
}

/** One lecture's test summary, re-read on every `runner` push. Mount it per lecture (a `key`). */
export function useSummaryTry({ course, lecture, kind }: Selected): TryView {
  const { getError, markStarted } = useRunnerStatus()
  const [state, setState] = useState(BLANK)
  const newest = useNewestRequest()
  // A second click before the first one's render would otherwise start twice.
  const out = useRef(false)
  // The text a replace was asked to store.
  const taken = useRef<string | null>(null)

  async function refresh() {
    try {
      const result = await newest(fetchSummaryTry(course, lecture, kind))
      if (!result) return
      const stored = result.status === 'none' && taken.current !== null && (await isStored())
      if (stored) taken.current = null
      setState((s) => ({ ...s, result, stored: s.stored || stored }))
    } catch {
      // The service banner says so; the next push reads again.
    }
  }

  async function isStored() {
    try {
      const { content } = await fetchSummaryContent(course, lecture, kind)
      return content === taken.current
    } catch {
      return false // Not known, so not claimed; the test is gone either way.
    }
  }

  useEffect(() => void refresh(), [])
  useNotify(() => void refresh(), ['runner'])

  async function act(run: () => Promise<RunInitResult | void>) {
    if (out.current) return
    out.current = true
    setState((s) => ({ ...s, busy: true }))
    try {
      const answer = await run()
      if (answer) toastInitResult(answer, { busy: t`Step already running` })
    } catch (e) {
      toastFailure(e)
    }
    await refresh()
    out.current = false
    setState((s) => ({ ...s, busy: false }))
  }

  const error = getError(course, lecture, kind)
  return {
    result: state.result,
    replace: {
      state: replaceState(state.replacing, state.result?.status, error, state.stored),
      error,
    },
    busy: state.busy,
    start: () =>
      act(async () => {
        // The try is written under the stored settings, so what is typed goes first.
        if (!(await promptStore.saveAll([null, course]))) return
        taken.current = null
        setState((s) => ({ ...s, replacing: false, stored: false }))
        return startSummaryTry(course, lecture, kind)
      }),
    take: () =>
      act(async () => {
        const answer = await replaceWithSummaryTry(course, lecture, kind)
        if (answer.status === 'started') {
          markStarted(course, lecture, kind)
          taken.current = state.result?.content ?? null
          setState((s) => ({ ...s, replacing: true }))
        }
        return answer
      }),
    drop: () =>
      act(async () => {
        taken.current = null
        setState((s) => ({ ...s, replacing: false }))
        await dropSummaryTry(course, lecture, kind)
      }),
  }
}
