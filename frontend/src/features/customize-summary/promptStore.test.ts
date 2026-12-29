import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SummaryPrompt, SummaryPromptPatch } from '@/types'
import { RequestError } from '@/services/http'
import { createPromptStore, shownSettings, type PromptApi, type Scope } from './promptStore'

const BASE: SummaryPrompt = {
  sections: [
    {
      id: 'abstract',
      kind: 'builtin',
      title: 'A',
      text: null,
      on: true,
      changed: [],
      deletable: false,
    },
  ],
  length: 'normal',
  instructions: '',
  changed: [],
}

// A service whose every answer waits to be let through, one at a time.
function fakeService() {
  const calls: { scope: Scope; patch?: SummaryPromptPatch; settle: (err?: unknown) => void }[] = []
  let stored = BASE
  const answer = <T>(scope: Scope, patch: SummaryPromptPatch | undefined, make: () => T) =>
    new Promise<T>((resolve, reject) =>
      calls.push({ scope, patch, settle: (err) => (err ? reject(err) : resolve(make())) }),
    )
  const api: PromptApi = {
    fetch: (scope) => answer(scope, undefined, () => stored),
    patch: (scope, patch) =>
      answer(scope, patch, () => {
        const sections = stored.sections.map((s) => {
          const on = patch.sections?.[s.id]?.on
          return on == null ? s : { ...s, on }
        })
        stored = {
          ...stored,
          sections,
          instructions: patch.instructions ?? stored.instructions,
          length: patch.length ?? stored.length,
        }
        return stored
      }),
    add: (scope, { title, text }) =>
      answer(scope, undefined, () => {
        const own = { id: 'own-1', kind: 'own', title, text, on: true, changed: [] } as const
        stored = {
          ...stored,
          sections: [...stored.sections, { ...own, changed: [], deletable: true }],
        }
        return { id: 'own-1', settings: stored }
      }),
    remove: (scope) => answer(scope, undefined, () => stored),
    clear: (course) => answer(course, undefined, () => (stored = BASE)),
  }
  const next = async (err?: unknown) => {
    calls.shift()!.settle(err)
    await vi.advanceTimersByTimeAsync(0)
  }
  return { api, calls, next }
}

describe('createPromptStore', () => {
  let service: ReturnType<typeof fakeService>
  let store: ReturnType<typeof createPromptStore>
  const onFailed = vi.fn()

  beforeEach(async () => {
    vi.useFakeTimers()
    onFailed.mockReset()
    service = fakeService()
    store = createPromptStore(
      service.api,
      (id) => (id === 'abstract' ? 'One paragraph.' : null),
      onFailed,
    )
    store.load(null)
    await vi.advanceTimersByTimeAsync(0)
    await service.next()
  })
  afterEach(() => vi.useRealTimers())

  const text = () =>
    store.get(null).typed.instructions?.value ?? store.get(null).stored?.instructions

  it('sends one request at a time, in the order of the changes', async () => {
    store.change(null, { length: 'short' })
    store.change(null, { length: 'long' })
    await vi.advanceTimersByTimeAsync(0)
    expect(service.calls.map((c) => c.patch)).toEqual([{ length: 'short' }])
    expect(shownSettings(store.get(null))?.length).toBe('long')
    await service.next()
    expect(shownSettings(store.get(null))?.length).toBe('long')
    expect(service.calls.map((c) => c.patch)).toEqual([{ length: 'long' }])
  })

  it('waits for a pause in the typing, and never lands an answer over newer text', async () => {
    store.focus(null, 'instructions')
    store.type(null, 'instructions', 'one')
    await vi.advanceTimersByTimeAsync(500)
    expect(service.calls).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(200)
    store.type(null, 'instructions', 'one two')
    await service.next()
    expect(text()).toBe('one two')
    await vi.advanceTimersByTimeAsync(700)
    expect(service.calls[0].patch).toEqual({ instructions: 'one two' })
  })

  it('keeps a refetch from replacing text that is not stored', async () => {
    store.focus(null, 'instructions')
    store.type(null, 'instructions', 'typing')
    store.load(null)
    await vi.advanceTimersByTimeAsync(0)
    await service.next()
    expect(text()).toBe('typing')
  })

  it('stores text in the scope it was typed in, once left', async () => {
    store.type('Algebra', 'instructions', 'course')
    store.blur('Algebra')
    store.load(null)
    await vi.advanceTimersByTimeAsync(0)
    expect(service.calls[0]).toMatchObject({
      scope: 'Algebra',
      patch: { instructions: 'course' },
    })
  })

  it('takes a failed switch back, keeps failed text, and tells of both', async () => {
    store.change(null, { sections: { abstract: { on: false } } })
    store.type(null, 'instructions', 'kept')
    store.blur(null)
    await vi.advanceTimersByTimeAsync(0)
    await service.next(new Error('locked'))
    expect(shownSettings(store.get(null))?.sections[0].on).toBe(true)
    await service.next(new Error('locked'))
    expect(text()).toBe('kept')
    expect(onFailed).toHaveBeenCalledTimes(2)
    expect(store.outcome().ok).toBe(false)
  })

  it("keeps one scope's typing pause running while another is typed in", async () => {
    store.type('Algebra', 'instructions', 'theirs')
    await vi.advanceTimersByTimeAsync(300)
    store.type(null, 'instructions', 'x')
    await vi.advanceTimersByTimeAsync(400)
    expect(service.calls.map((c) => c.scope)).toEqual(['Algebra'])
  })

  it('holds a new section until it has a title, then moves its later text to the stored one', async () => {
    const key = store.addDraft(null)
    store.focus(null, 'text:new')
    store.type(null, 'text:new', 'five')
    await vi.advanceTimersByTimeAsync(700)
    expect(service.calls).toHaveLength(0)
    store.type(null, 'title:new', 'Questions')
    store.blur(null)
    store.focus(null, 'text:new')
    await vi.advanceTimersByTimeAsync(0)
    store.type(null, 'text:new', 'five questions')
    await service.next()
    const state = store.get(null)
    expect(state.draft).toBeNull()
    expect(state.rowKeys['own-1']).toBe(key)
    expect(state.focused).toBe('text:own-1')
    expect(state.typed['text:own-1'].value).toBe('five questions')
  })

  it('gives a course back after the saves before it, dropping what it had typed', async () => {
    store.change('Algebra', { length: 'long' })
    store.addDraft('Algebra')
    store.type('Algebra', 'title:new', 'Questions')
    store.type('Algebra', 'instructions', 'course')
    store.clear('Algebra')
    expect(store.get('Algebra')).toMatchObject({ typed: {}, draft: null })
    await vi.advanceTimersByTimeAsync(700)
    expect(service.calls.map((c) => c.patch)).toEqual([{ length: 'long' }])
    await service.next()
    expect(shownSettings(store.get('Algebra'))?.length).toBe('long')
    await service.next()
    expect(shownSettings(store.get('Algebra'))?.length).toBe('normal')
    expect(service.calls).toHaveLength(0)
  })

  it("keeps a section begun after a course was given back out of the dropped one's answer", async () => {
    store.addDraft('Algebra')
    store.type('Algebra', 'title:new', 'Old')
    store.blur('Algebra')
    store.clear('Algebra')
    const key = store.addDraft('Algebra')
    await vi.advanceTimersByTimeAsync(0)
    await service.next()
    expect(store.get('Algebra').draft).toMatchObject({ key, title: '' })
  })

  it('shows a refused title at its box alone, and sends it again only once it changes', async () => {
    store.addDraft(null)
    store.type(null, 'title:new', 'A')
    store.blur(null)
    await vi.advanceTimersByTimeAsync(0)
    await service.next(new RequestError('taken', 'summary_section_title_taken', { title: 'A' }))
    expect(store.get(null).draft).toMatchObject({ title: 'A', sending: false })
    expect(store.get(null).draft?.refused?.code).toBe('summary_section_title_taken')
    expect(onFailed).not.toHaveBeenCalled()
    store.blur(null)
    await vi.advanceTimersByTimeAsync(0)
    expect(service.calls).toHaveLength(0)
    store.type(null, 'title:new', 'B')
    store.blur(null)
    await vi.advanceTimersByTimeAsync(0)
    expect(service.calls).toHaveLength(1)
  })
})
