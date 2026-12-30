import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SummaryPrompt, SummaryPromptPatch } from '@/types'
import { RequestError } from '@/services/http'
import { resetPatch } from './promptEdits'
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
  const calls: {
    scope: Scope
    patch?: SummaryPromptPatch
    removed?: string
    settle: (err?: unknown) => void
  }[] = []
  let stored = BASE
  const answer = <T>(
    scope: Scope,
    patch: SummaryPromptPatch | undefined,
    make: () => T,
    removed?: string,
  ) =>
    new Promise<T>((resolve, reject) =>
      calls.push({ scope, patch, removed, settle: (err) => (err ? reject(err) : resolve(make())) }),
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
    remove: (scope, id) =>
      answer(
        scope,
        undefined,
        () => (stored = { ...stored, sections: stored.sections.filter((s) => s.id !== id) }),
        id,
      ),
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

  it('gives a section back whole, text still being saved included', async () => {
    store.type('Algebra', 'text:abstract', 'mine')
    store.blur('Algebra')
    store.reset('Algebra', resetPatch('abstract'), ['text:abstract'])
    await vi.advanceTimersByTimeAsync(0)
    await service.next()
    expect(service.calls[0].patch).toEqual({
      sections: { abstract: { title: null, text: null, on: null } },
    })
  })

  const addAndDrop = async () => {
    store.addDraft(null)
    store.type(null, 'title:new', 'Questions')
    store.blur(null)
    await vi.advanceTimersByTimeAsync(0)
    store.dropDraft(null)
    expect(store.get(null).draft).toBeNull()
  }
  const ids = () => store.get(null).stored?.sections.map((s) => s.id)

  it('removes a section deleted while being added, before it shows', async () => {
    await addAndDrop()
    await service.next()
    expect(ids()).toEqual(['abstract'])
    expect(service.calls.map((c) => c.removed)).toEqual(['own-1'])
    await service.next()
    expect(ids()).toEqual(['abstract'])
    expect(service.calls).toHaveLength(0)
  })

  it('never sends a section deleted before its add went out', async () => {
    store.change(null, { length: 'short' })
    await addAndDrop()
    await service.next()
    expect(service.calls).toHaveLength(0)
    expect(ids()).toEqual(['abstract'])
    expect(store.outcome().n).toBe(1)
  })

  it('stores a new section of the same title only after removing the deleted one', async () => {
    await addAndDrop()
    const key = store.addDraft(null)
    store.type(null, 'title:new', 'Questions')
    store.blur(null)
    await service.next()
    expect(service.calls.map((c) => c.removed)).toEqual(['own-1'])
    await service.next()
    expect(store.get(null).draft).toMatchObject({ key, sending: true })
    await service.next()
    expect(ids()).toEqual(['abstract', 'own-1'])
    expect(store.get(null).draft).toBeNull()
  })

  it('shows what is stored when a deleted section could not be removed', async () => {
    await addAndDrop()
    await service.next()
    await service.next(new Error('locked'))
    expect(onFailed).toHaveBeenCalledTimes(1)
    await service.next()
    expect(ids()).toEqual(['abstract', 'own-1'])
  })

  it('says nothing of a refused title once its section is deleted', async () => {
    await addAndDrop()
    await service.next(new RequestError('taken', 'summary_section_title_taken', { title: 'A' }))
    expect(onFailed).not.toHaveBeenCalled()
    expect(service.calls).toHaveLength(0)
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
    await vi.advanceTimersByTimeAsync(0)
    store.clear('Algebra')
    const key = store.addDraft('Algebra')
    await service.next()
    expect(store.get('Algebra').draft).toMatchObject({ key, title: '' })
  })

  it('shows a refused title at its box alone, and sends it again only once it changes', async () => {
    store.show(null, store.addDraft(null))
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

  const taken = () => new RequestError('taken', 'summary_section_title_taken', { title: 'A' })

  const rename = async (leave: () => void) => {
    store.addDraft(null)
    store.type(null, 'title:new', 'Questions')
    store.blur(null)
    await vi.advanceTimersByTimeAsync(0)
    await service.next()
    // Its row keeps the key it had while new.
    store.show(null, 'new-1')
    store.type(null, 'title:own-1', 'A')
    store.blur(null)
    await vi.advanceTimersByTimeAsync(0)
    leave()
    await service.next(taken())
    expect(store.get(null).typed['title:own-1'].refused?.code).toBe('summary_section_title_taken')
  }

  it.each([
    ['the page was left', () => store.leave(null)],
    ['another scope is shown', () => store.show('Algebra', 'new-1')],
    ['its row was closed', () => store.show(null, null)],
  ])('toasts a refused title when %s', async (_, leave) => {
    await rename(leave)
    expect(onFailed).toHaveBeenCalledTimes(1)
  })

  it('says a refused title at its box alone while the box is shown', async () => {
    await rename(() => {})
    expect(onFailed).not.toHaveBeenCalled()
  })

  it("toasts a new section's refused title once the page is left", async () => {
    store.show(null, store.addDraft(null))
    store.type(null, 'title:new', 'A')
    store.leave(null)
    await vi.advanceTimersByTimeAsync(0)
    await service.next(taken())
    expect(onFailed).toHaveBeenCalledTimes(1)
  })

  it('does not take an earlier answer for the same words typed again', async () => {
    store.focus(null, 'instructions')
    for (const value of ['abc', 'abcd']) {
      store.type(null, 'instructions', value)
      await vi.advanceTimersByTimeAsync(700)
    }
    store.type(null, 'instructions', 'abc')
    await service.next()
    store.blur(null)
    await service.next()
    expect(service.calls.map((c) => c.patch)).toEqual([{ instructions: 'abc' }])
  })

  const addWhileAdding = async () => {
    const first = store.addDraft(null)
    store.type(null, 'title:new', 'Slow')
    store.blur(null)
    await vi.advanceTimersByTimeAsync(0)
    const second = store.addDraft(null)
    expect(second).not.toBe(first)
    store.show(null, second)
    return { first, second }
  }

  it('opens a fresh section once the one being added is stored', async () => {
    const { second } = await addWhileAdding()
    expect(store.addDraft(null)).toBe(second)
    await service.next()
    expect(store.get(null).draft).toMatchObject({ key: second, title: '', text: '' })
    expect(ids()).toEqual(['abstract', 'own-1'])
  })

  const leaves: [string, () => void][] = [
    ['another row is opened', () => store.show(null, 'abstract')],
    ['the page is left', () => store.leave(null)],
  ]

  it.each(leaves)('drops the blank section a slow add opened once %s', async (_, leave) => {
    const { second } = await addWhileAdding()
    await service.next()
    expect(store.get(null).draft?.key).toBe(second)
    leave()
    expect(store.get(null).draft).toBeNull()
  })

  it.each(leaves)('keeps a new section with only its text typed when %s', async (_, leave) => {
    const key = store.addDraft(null)
    store.show(null, key)
    store.type(null, 'text:new', 'five')
    leave()
    expect(store.get(null).draft).toMatchObject({ key, title: '', text: 'five' })
  })

  it('keeps a blank section while its row is the open one, or was just closed', async () => {
    const { second } = await addWhileAdding()
    await service.next()
    store.show(null, second)
    expect(store.get(null).draft?.key).toBe(second)
    store.show(null, null)
    expect(store.get(null).draft?.key).toBe(second)
  })

  it('keeps a refused section as the new one when another was asked for', async () => {
    const { first } = await addWhileAdding()
    await service.next(taken())
    expect(store.get(null).draft).toMatchObject({ key: first, title: 'Slow' })
    expect(store.addDraft(null)).toBe(first)
  })

  it('sends the newer title of a refused new section, then opens the one asked for', async () => {
    const { second } = await addWhileAdding()
    store.type(null, 'title:new', 'Slower')
    await vi.advanceTimersByTimeAsync(700)
    await service.next(taken())
    await vi.advanceTimersByTimeAsync(700)
    await service.next()
    expect(store.get(null).draft?.key).toBe(second)
  })

  it('forgets the section asked for once the page is left', async () => {
    await addWhileAdding()
    store.leave(null)
    await service.next()
    expect(store.get(null).draft).toBeNull()
  })

  it('turns the section asked for into the new one when the one being added is deleted', async () => {
    const { second } = await addWhileAdding()
    expect(store.dropDraft(null)).toBe(second)
    expect(store.get(null)).toMatchObject({ draft: { key: second, title: '' }, next: null })
    await service.next()
    expect(service.calls.map((c) => c.removed)).toEqual(['own-1'])
    await service.next()
    expect(store.get(null).draft?.key).toBe(second)
    expect(ids()).toEqual(['abstract'])
  })

  it('forgets the section asked for when the blank one is left for another row', async () => {
    await addWhileAdding()
    store.show(null, 'abstract')
    expect(store.dropDraft(null, true)).toBeUndefined()
    expect(store.get(null)).toMatchObject({ draft: null, next: null })
  })

  it('forgets the section asked for once another row is opened', async () => {
    await addWhileAdding()
    store.show(null, 'abstract')
    await service.next()
    expect(store.get(null)).toMatchObject({ draft: null, next: null })
  })

  it('forgets the section asked for when a refused one was left without a title', async () => {
    const { first } = await addWhileAdding()
    store.type(null, 'title:new', '')
    await service.next(taken())
    expect(store.get(null)).toMatchObject({ draft: { key: first }, next: null })
  })

  it('tells of a refused way back and shows what is stored again', async () => {
    store.reset('Algebra', resetPatch('abstract'), ['title:abstract', 'text:abstract'])
    await vi.advanceTimersByTimeAsync(0)
    const err = taken()
    await service.next(err)
    expect(onFailed).toHaveBeenCalledWith(err)
    expect(service.calls).toMatchObject([{ scope: 'Algebra', patch: undefined }])
  })
})
