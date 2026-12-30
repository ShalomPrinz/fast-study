import { useEffect, useState, useSyncExternalStore } from 'react'
import { t } from '@lingui/core/macro'
import {
  addSummarySection,
  clearSummaryPrompt,
  deleteSummarySection,
  fetchSummaryPrompt,
  patchSummaryPrompt,
} from '@/services/backend'
import { isConnectionError } from '@/services/http'
import { toast } from '@/services/toaster'
import { useNotify } from '@/shared/hooks/useNotify'
import { toastFailure } from '@/shared/utils/failure'
import { createPromptStore, type Scope, type ScopeState } from './promptStore'
import { builtinText } from '@/features/customize-summary/sections/builtinSections'

// How long the header's "Saved" stays up, as on Settings.
const SAVED_MARK_MS = 2500

export const promptStore = createPromptStore(
  {
    fetch: fetchSummaryPrompt,
    patch: patchSummaryPrompt,
    add: addSummarySection,
    remove: deleteSummarySection,
    clear: clearSummaryPrompt,
  },
  builtinText,
  // The service banner says what is down; that this save went nowhere is still owed.
  (err) =>
    isConnectionError(err)
      ? toast('error', t`Couldn't save all settings. Restart the app and try again.`)
      : toastFailure(err),
)

/** One scope's settings with its unsaved edits, read on mount and after every settings notify. */
export function usePromptScope(scope: Scope): ScopeState {
  useEffect(() => promptStore.load(scope), [scope])
  useNotify(() => promptStore.load(scope), ['settings'])
  return useSyncExternalStore(promptStore.subscribe, () => promptStore.get(scope))
}

/** What `SaveStatus` shows: a tick for a moment after each landed save, none after a failed one. */
export function useSavedTick(): number {
  const outcome = useSyncExternalStore(promptStore.subscribe, promptStore.outcome)
  // The verdict of a save from before this visit is no news.
  const [seen, setSeen] = useState(outcome.n)
  useEffect(() => {
    const timer = setTimeout(() => setSeen(outcome.n), SAVED_MARK_MS)
    return () => clearTimeout(timer)
  }, [outcome.n])
  return outcome.ok && outcome.n > seen ? outcome.n : 0
}
