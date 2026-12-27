import { describe, expect, it } from 'vitest'
import { createBackEntry, isOwn, type BackHistory } from './backEntry'

// A history stack whose go pops at once and fires one popstate with the entry it lands on.
function fakeWindow(): BackHistory & { stack: unknown[]; pressBack(): void; moves: number } {
  const stack: unknown[] = [null]
  const listeners = new Set<(event: PopStateEvent) => void>()
  const win = {
    stack,
    moves: 0,
    pressBack: () => win.history.go(-1),
    history: {
      get state() {
        return stack.at(-1)
      },
      pushState: (state: unknown) => void stack.push(state),
      go: (delta = 0) => {
        win.moves++
        stack.splice(stack.length + delta)
        for (const listener of listeners) listener({ state: stack.at(-1) } as PopStateEvent)
      },
    },
    addEventListener: (_type: 'popstate', listener: (event: PopStateEvent) => void) =>
      void listeners.add(listener),
    removeEventListener: (_type: 'popstate', listener: (event: PopStateEvent) => void) =>
      void listeners.delete(listener),
  }
  return win
}

describe('createBackEntry', () => {
  it('closes the top layer only: back on a form over a summary keeps the summary', () => {
    const win = fakeWindow()
    let summaryOpen = true
    let formOpen = true
    const summary = createBackEntry(win, 'summary', () => (summaryOpen = false))
    const form = createBackEntry(win, 'form', () => (formOpen = false))
    summary.set(true)
    form.set(true)
    win.pressBack()
    expect([formOpen, summaryOpen]).toEqual([false, true])
    win.pressBack()
    expect(summaryOpen).toBe(false)
    expect(win.stack).toEqual([null])
  })

  it('keeps both layers under a third that back closes', () => {
    const win = fakeWindow()
    const closed: string[] = []
    for (const key of ['summary', 'study', 'form']) {
      createBackEntry(win, key, () => closed.push(key)).set(true)
    }
    win.pressBack()
    expect(closed).toEqual(['form'])
    win.pressBack()
    expect(closed).toEqual(['form', 'study'])
  })

  it('takes its entry off when the layer closes another way, without calling back', async () => {
    const win = fakeWindow()
    let backs = 0
    const form = createBackEntry(win, 'form', () => backs++)
    form.set(true)
    form.set(true)
    expect(win.stack).toEqual([null, { form: true }])
    form.set(false)
    await Promise.resolve()
    expect(win.stack).toEqual([null])
    expect(backs).toBe(0)
  })

  it('takes two layers off in one move when both close in the same task', async () => {
    const win = fakeWindow()
    const summary = createBackEntry(win, 'summary', () => {})
    const form = createBackEntry(win, 'form', () => {})
    summary.set(true)
    form.set(true)
    form.set(false)
    summary.set(false)
    await Promise.resolve()
    expect(win.stack).toEqual([null])
    expect(win.moves).toBe(1)
  })

  it('shows a layer opened as another closes only once that one’s entry is off', async () => {
    const win = fakeWindow()
    // As a browser does, the move lands some time after go returns.
    const { go } = win.history
    let land = () => {}
    win.history.go = (delta) => void (land = () => go(delta))
    let sheetOpen = true
    const summary = createBackEntry(win, 'summary', () => {})
    const sheet = createBackEntry(win, 'sheet', () => (sheetOpen = false))
    summary.set(true)
    summary.set(false)
    sheet.set(true)
    await Promise.resolve()
    expect(win.stack).toEqual([null, { summary: true }])
    land()
    expect(sheetOpen).toBe(true)
    expect(win.stack).toEqual([null, { sheet: true }])
    go(-1)
    expect(sheetOpen).toBe(false)
    expect(win.stack).toEqual([null])
  })

  it('keeps a layer that the back closing another one shows', () => {
    const win = fakeWindow()
    let sheetOpen = true
    const summary = createBackEntry(win, 'summary', () => sheet.set(true))
    const sheet = createBackEntry(win, 'sheet', () => (sheetOpen = false))
    summary.set(true)
    win.pressBack()
    expect(sheetOpen).toBe(true)
    expect(win.stack).toEqual([null, { sheet: true }])
    win.pressBack()
    expect(sheetOpen).toBe(false)
  })

  it('leaves out a waiting layer that closed before its turn', async () => {
    const win = fakeWindow()
    const summary = createBackEntry(win, 'summary', () => {})
    const sheet = createBackEntry(win, 'sheet', () => {})
    summary.set(true)
    summary.set(false)
    sheet.set(true)
    sheet.set(false)
    await Promise.resolve()
    expect(win.stack).toEqual([null])
    expect(win.moves).toBe(1)
  })

  it('reads only its own entries', () => {
    expect(isOwn({ form: true }, 'form')).toBe(true)
    expect(isOwn({ summary: true }, 'form')).toBe(false)
    expect(isOwn(null, 'form')).toBe(false)
  })
})
