// A layer over the screen that Android's back button closes first: a history entry of its own while
// it shows. An entry carries its own `key` and those of the layers under it, so a pop closes only the
// layers missing from the entry it lands on.

export interface BackHistory {
  history: Pick<History, 'state' | 'pushState' | 'go'>
  addEventListener(type: 'popstate', listener: (event: PopStateEvent) => void): void
  removeEventListener(type: 'popstate', listener: (event: PopStateEvent) => void): void
}

export interface BackEntry {
  // Shows or hides the layer; hiding it by other means than back takes its entry off too.
  set(shown: boolean): void
  dispose(): void
}

// Entries taken off in one task go in one step: two back() calls in a row may move only once.
const pending = new WeakMap<BackHistory['history'], number>()

function goBack(history: BackHistory['history']) {
  const steps = pending.get(history) ?? 0
  pending.set(history, steps + 1)
  if (steps > 0) return
  queueMicrotask(() => {
    const total = pending.get(history) ?? 0
    pending.delete(history)
    history.go(-total)
  })
}

export function createBackEntry(win: BackHistory, key: string, onBack: () => void): BackEntry {
  let pushed = false
  const onPop = (event: PopStateEvent) => {
    if (!pushed || isOwn(event.state, key)) return
    pushed = false
    onBack()
  }
  win.addEventListener('popstate', onPop)
  return {
    set(shown) {
      if (shown === pushed) return
      pushed = shown
      if (shown) win.history.pushState({ ...win.history.state, [key]: true }, '')
      else goBack(win.history)
    },
    dispose: () => win.removeEventListener('popstate', onPop),
  }
}

// Whether the `key` layer shows at a history entry of this state.
export const isOwn = (state: unknown, key: string): boolean =>
  typeof state === 'object' && state !== null && (state as Record<string, unknown>)[key] === true
