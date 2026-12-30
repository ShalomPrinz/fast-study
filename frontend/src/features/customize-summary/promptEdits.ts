import type {
  ServiceFailure,
  SummaryPages,
  SummaryPrompt,
  SummaryPromptPatch,
  SummarySection,
} from '@/types'

export const MAX_PAGES = 20
// The preset lengths, as the backend's prompt spells them.
export const PRESET_PAGES = {
  short: { min: 1, max: 2 },
  normal: { min: 2, max: 4 },
  long: { min: 4, max: 7 },
} satisfies Record<string, SummaryPages>
export const MAX_TITLE = 80

// Text the user types, held by the box it is in: `title:<id>`, `text:<id>` or `instructions`.
export type FieldKey = string
// The id a new section goes by until its title is stored.
export const NEW = 'new'

export interface TypedValue {
  value: string
  // `sending` and `saved` speak of this very value; typing more makes it `unsaved` again.
  state: 'unsaved' | 'sending' | 'saved'
  // The service refused this title; it is not sent again until it changes.
  refused?: ServiceFailure
}
export type Typed = Record<FieldKey, TypedValue>

// A new own section before the service holds it. `key` stays its row's key once it does.
export interface Draft {
  key: string
  title: string
  text: string
  sending: boolean
  refused?: ServiceFailure
}

/** What the user's own text of a section is stored as: null, the built-in wording, when a built-in's box was
 *  emptied or still says what it said. */
export function textToSend(value: string, builtin: string | null): string | null {
  if (builtin === null) return value
  const typed = value.trim()
  return typed === '' || typed === builtin.trim() ? null : value
}

/** The pages a length asks for, preset or own. */
export function pagesOf(length: SummaryPrompt['length']): SummaryPages {
  return typeof length === 'string' ? PRESET_PAGES[length] : length
}

/** One end of a range moved to `value`, taking the other along when it passes it. */
export function moveEnd(pages: SummaryPages, end: 'min' | 'max', value: number): SummaryPages {
  return end === 'min'
    ? { min: value, max: Math.max(value, pages.max) }
    : { min: Math.min(value, pages.min), max: value }
}

/** Whether a course's settings hold anything of its own, a change or a section it made. */
export function hasOwnSettings(settings: SummaryPrompt): boolean {
  return (
    settings.changed.length > 0 ||
    settings.sections.some((s) => s.changed.length > 0 || s.deletable)
  )
}

function splitKey(key: FieldKey): { field: string; id: string } {
  const at = key.indexOf(':')
  return at < 0 ? { field: key, id: '' } : { field: key.slice(0, at), id: key.slice(at + 1) }
}

/** The change that stores one typed value, or null while it cannot be stored (no title). */
export function fieldPatch(
  key: FieldKey,
  value: string,
  builtinText: (id: string) => string | null,
): SummaryPromptPatch | null {
  const { field, id } = splitKey(key)
  if (field === 'instructions') return { instructions: value }
  if (field === 'title') {
    return value.trim() ? { sections: { [id]: { title: value.trim() } } } : null
  }
  return { sections: { [id]: { text: textToSend(value, builtinText(id)) } } }
}

/** The boxes to store now. While the user is still in a box, a half-typed title waits, and so does a value that
 *  would put other text in the box under them (an emptied built-in). */
export function dueFields(
  typed: Typed,
  focused: FieldKey | null,
  builtinText: (id: string) => string | null,
): FieldKey[] {
  return Object.keys(typed).filter((key) => {
    const { value, state, refused } = typed[key]
    if (state !== 'unsaved' || refused) return false
    if (!fieldPatch(key, value, builtinText)) return false
    if (key !== focused) return true
    const { field, id } = splitKey(key)
    if (field === 'title') return false
    return !(field === 'text' && builtinText(id) !== null && value.trim() === '')
  })
}

/** Typed text still worth holding over the stored settings: what is not stored yet, and the box in use. */
export function pruneTyped(typed: Typed, focused: FieldKey | null, stored: SummaryPrompt): Typed {
  const ids = new Set(stored.sections.map((s) => s.id))
  return Object.fromEntries(
    Object.entries(typed).filter(([key, { state }]) => {
      const { id } = splitKey(key)
      if (id && !ids.has(id)) return false
      return state !== 'saved' || key === focused
    }),
  )
}

/** The settings as they will be once `patch` lands; what it sends back to the general settings shows only then. */
export function withPatch(settings: SummaryPrompt, patch: SummaryPromptPatch): SummaryPrompt {
  const at = (id: string) => {
    const i = patch.order?.indexOf(id) ?? 0
    return i < 0 ? Infinity : i
  }
  const sections = settings.sections.map((s) => {
    const on = patch.sections?.[s.id]?.on
    return on == null ? s : { ...s, on }
  })
  return {
    ...settings,
    sections: patch.order ? sections.sort((a, b) => at(a.id) - at(b.id)) : sections,
    length: patch.length ?? settings.length,
  }
}

export interface SectionRow {
  // Its React key, the same before and after a new section is stored, so its boxes keep the focus.
  key: string
  id: string
  kind: SummarySection['kind'] | typeof NEW
  title: string
  // The title the service holds, whatever is typed over it; null for a new section.
  storedTitle: string | null
  text: string
  on: boolean
  changed: SummarySection['changed']
  deletable: boolean
  // Why the title is not stored: nothing typed, or the service's answer.
  titleProblem: 'blank' | ServiceFailure | null
}

/** The rows the page lists: the settings, with the typed text over them and the new section last. */
export function sectionRows(
  settings: SummaryPrompt,
  typed: Typed,
  draft: Draft | null,
  rowKeys: Record<string, string>,
  builtin: { name: (id: string) => string | null; text: (id: string) => string | null },
): SectionRow[] {
  const rows: SectionRow[] = settings.sections.map((s) => {
    const title = typed[`title:${s.id}`]
    return {
      key: rowKeys[s.id] ?? s.id,
      id: s.id,
      kind: s.kind,
      title: title?.value ?? builtin.name(s.id) ?? s.title ?? '',
      storedTitle: s.title,
      text: typed[`text:${s.id}`]?.value ?? s.text ?? builtin.text(s.id) ?? '',
      on: s.on,
      changed: s.changed,
      deletable: s.deletable,
      titleProblem: title && !title.value.trim() ? 'blank' : (title?.refused ?? null),
    }
  })
  if (!draft) return rows
  return [
    ...rows,
    {
      key: draft.key,
      id: NEW,
      kind: NEW,
      title: draft.title,
      storedTitle: null,
      text: draft.text,
      on: true,
      changed: [],
      deletable: true,
      titleProblem: draft.text.trim() && !draft.title.trim() ? 'blank' : (draft.refused ?? null),
    },
  ]
}

/** The change that gives a section back what its scope follows. By default every field, not only those the
 *  last answer marked as changed: a save still out may be changing another. */
export function resetPatch(
  id: string,
  fields: SummarySection['changed'] = ['title', 'text', 'on'],
): SummaryPromptPatch {
  return { sections: { [id]: Object.fromEntries(fields.map((field) => [field, null])) } }
}
