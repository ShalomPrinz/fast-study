import type { SummaryPrompt, SummaryPromptPatch } from '@/types'
import { failureOf } from '@/shared/utils/failure'
import {
  dueFields,
  fieldPatch,
  NEW,
  pruneTyped,
  withPatch,
  type Draft,
  type FieldKey,
  type Typed,
} from './promptEdits'

// null is the settings all courses follow.
export type Scope = string | null

export interface PromptApi {
  fetch: (scope: Scope) => Promise<SummaryPrompt>
  patch: (scope: Scope, patch: SummaryPromptPatch) => Promise<SummaryPrompt>
  clear: (course: string) => Promise<SummaryPrompt>
  add: (
    scope: Scope,
    section: { title: string; text: string },
  ) => Promise<{ id: string; settings: SummaryPrompt }>
  remove: (scope: Scope, id: string) => Promise<SummaryPrompt>
}

export interface ScopeState {
  // The last answer; null until the first.
  stored: SummaryPrompt | null
  loadFailed: boolean
  // Changes shown at once and not answered yet.
  waiting: SummaryPromptPatch[]
  typed: Typed
  focused: FieldKey | null
  draft: Draft | null
  rowKeys: Record<string, string>
}

// The last save's verdict; `n` grows with each, so two in a row are told apart.
export interface SaveOutcome {
  n: number
  ok: boolean
}

const EMPTY: ScopeState = {
  stored: null,
  loadFailed: false,
  waiting: [],
  typed: {},
  focused: null,
  draft: null,
  rowKeys: {},
}
const TYPING_PAUSE_MS = 600
const TITLE_REFUSALS = ['summary_section_title_invalid', 'summary_section_title_taken']

/** The page's settings and unsaved text, per scope. It outlives the page, so a save still out when the user
 *  leaves lands or reports, and text that failed to save is there on return. Every request, reads included,
 *  waits for the one before it, so no answer is older than what it lands on. */
export function createPromptStore(
  api: PromptApi,
  builtinText: (id: string) => string | null,
  onFailed: (err: unknown) => void,
) {
  const scopes = new Map<Scope, ScopeState>()
  const listeners = new Set<() => void>()
  const loading = new Set<Scope>()
  let outcome: SaveOutcome = { n: 0, ok: true }
  let drafts = 0
  const timers = new Map<Scope, ReturnType<typeof setTimeout>>()
  let queue: Promise<void> = Promise.resolve()

  const get = (scope: Scope): ScopeState => scopes.get(scope) ?? EMPTY

  function set(scope: Scope, change: Partial<ScopeState>) {
    scopes.set(scope, { ...get(scope), ...change })
    for (const listener of listeners) listener()
  }

  function setTyped(scope: Scope, key: FieldKey, value: Typed[FieldKey]) {
    set(scope, { typed: { ...get(scope).typed, [key]: value } })
  }

  function dropTyped(scope: Scope, keys: FieldKey[]) {
    const typed = { ...get(scope).typed }
    for (const key of keys) delete typed[key]
    set(scope, { typed })
  }

  function land(scope: Scope, stored: SummaryPrompt) {
    const { typed, focused } = get(scope)
    set(scope, { stored, loadFailed: false, typed: pruneTyped(typed, focused, stored) })
  }

  // One write in the queue; a `job` answering false sent nothing. `failed` may take the failure to its own place by returning true.
  function save(job: () => Promise<void | false>, failed: (err: unknown) => boolean | void) {
    queue = queue.then(async () => {
      try {
        if ((await job()) === false) return
        outcome = { n: outcome.n + 1, ok: true }
      } catch (err) {
        outcome = { n: outcome.n + 1, ok: false }
        if (!failed(err)) onFailed(err)
      }
      for (const listener of listeners) listener()
    })
  }

  function load(scope: Scope) {
    if (loading.has(scope)) return
    loading.add(scope)
    queue = queue.then(async () => {
      loading.delete(scope)
      try {
        land(scope, await api.fetch(scope))
      } catch {
        set(scope, { loadFailed: true })
      }
    })
  }

  // A switch, a move or a length: shown and sent at once.
  function change(scope: Scope, patch: SummaryPromptPatch) {
    set(scope, { waiting: [...get(scope).waiting, patch] })
    const settle = () => set(scope, { waiting: get(scope).waiting.filter((p) => p !== patch) })
    save(
      async () => {
        const stored = await api.patch(scope, patch)
        settle()
        land(scope, stored)
      },
      () => {
        settle()
        load(scope)
      },
    )
  }

  function sendField(scope: Scope, key: FieldKey) {
    const { value } = get(scope).typed[key]
    const patch = fieldPatch(key, value, builtinText)
    if (!patch) return
    setTyped(scope, key, { value, state: 'sending' })
    // Text typed since, or dropped by a way back, is not this save's to mark.
    const mark = (typed: Typed[FieldKey]) => {
      if (get(scope).typed[key]?.value === value) setTyped(scope, key, typed)
    }
    save(
      async () => {
        const stored = await api.patch(scope, patch)
        mark({ value, state: 'saved' })
        land(scope, stored)
      },
      (err) => {
        const refused = titleRefusal(err)
        mark({ value, state: 'unsaved', ...(refused && { refused }) })
        if (!refused) load(scope)
        return !!refused
      },
    )
  }

  // The new section a request is about, unless it was dropped while the request was out.
  const sameDraft = (scope: Scope, key: string) => {
    const { draft } = get(scope)
    return draft?.key === key ? draft : null
  }

  function sendDraft(scope: Scope) {
    const draft = get(scope).draft
    if (!draft || draft.sending || draft.refused || !draft.title.trim()) return
    set(scope, { draft: { ...draft, sending: true } })
    const { key, title, text } = draft
    save(
      async () => {
        if (!sameDraft(scope, key)) return false
        const { id, settings } = await api.add(scope, { title: title.trim(), text })
        const now = sameDraft(scope, key)
        // Dropped while the add was out: removed before anything queued after it; a failed removal brings it back.
        if (!now) return land(scope, await api.remove(scope, id))
        // The row is now the stored section's; what was typed during the request follows it there.
        const { typed: before, focused, rowKeys } = get(scope)
        const typed = { ...before }
        if (now.title !== title) typed[`title:${id}`] = { value: now.title, state: 'unsaved' }
        if (now.text !== text) typed[`text:${id}`] = { value: now.text, state: 'unsaved' }
        set(scope, {
          draft: null,
          typed,
          focused: focused?.endsWith(`:${NEW}`) ? focused.replace(NEW, id) : focused,
          rowKeys: { ...rowKeys, [id]: key },
        })
        land(scope, settings)
        pause(scope)
      },
      (err) => {
        const refused = titleRefusal(err)
        const now = sameDraft(scope, key)
        if (now) {
          const same = now.title === title
          set(scope, { draft: { ...now, sending: false, ...(refused && same && { refused }) } })
        } else if (!refused) load(scope)
        return !!refused
      },
    )
  }

  function flush(scope: Scope) {
    const { typed, focused, draft } = get(scope)
    for (const key of dueFields(typed, focused, builtinText)) sendField(scope, key)
    if (draft && focused !== `title:${NEW}`) sendDraft(scope)
  }

  function pause(scope: Scope) {
    clearTimeout(timers.get(scope))
    timers.set(
      scope,
      setTimeout(() => flush(scope), TYPING_PAUSE_MS),
    )
  }

  return {
    get,
    outcome: () => outcome,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    load,
    change,

    type(scope: Scope, key: FieldKey, value: string) {
      const { draft } = get(scope)
      if (key === `title:${NEW}`) {
        if (draft) set(scope, { draft: { ...draft, title: value, refused: undefined } })
      } else if (key === `text:${NEW}`) {
        if (draft) set(scope, { draft: { ...draft, text: value } })
      } else setTyped(scope, key, { value, state: 'unsaved' })
      pause(scope)
    },

    focus: (scope: Scope, key: FieldKey) => set(scope, { focused: key }),

    // Leaving a box stores it, and so does leaving the page.
    blur(scope: Scope) {
      clearTimeout(timers.get(scope))
      const { stored, typed } = get(scope)
      set(scope, { focused: null, ...(stored && { typed: pruneTyped(typed, null, stored) }) })
      flush(scope)
    },

    // Drops what is typed there too, or it would be saved back over the way back.
    reset(scope: Scope, patch: SummaryPromptPatch, keys: FieldKey[]) {
      dropTyped(scope, keys)
      change(scope, patch)
    },

    addDraft(scope: Scope): string {
      const draft = get(scope).draft ?? {
        key: `${NEW}-${++drafts}`,
        title: '',
        text: '',
        sending: false,
      }
      set(scope, { draft })
      return draft.key
    },

    dropDraft(scope: Scope) {
      set(scope, { draft: null })
    },

    // Gives a whole course back to the general settings, with what is typed there and not stored yet.
    clear(course: string) {
      clearTimeout(timers.get(course))
      set(course, { typed: {}, draft: null })
      save(
        async () => land(course, await api.clear(course)),
        () => load(course),
      )
    },

    remove(scope: Scope, id: string) {
      dropTyped(scope, [`title:${id}`, `text:${id}`])
      save(
        async () => land(scope, await api.remove(scope, id)),
        () => load(scope),
      )
    },
  }
}

export type PromptStore = ReturnType<typeof createPromptStore>

// The settings a scope shows: the stored ones under the changes on their way.
export function shownSettings({ stored, waiting }: ScopeState): SummaryPrompt | null {
  return stored && waiting.reduce(withPatch, stored)
}

function titleRefusal(err: unknown) {
  const failure = failureOf(err)
  return failure.code && TITLE_REFUSALS.includes(failure.code) ? failure : undefined
}
