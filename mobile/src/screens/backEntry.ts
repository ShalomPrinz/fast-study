// A layer over the screen that Android's back button closes first: a history entry of its own while
// it shows. `key` marks its entry, so a pop that lands on it, or on any other layer's, is told apart.

export interface BackHistory {
  history: Pick<History, 'pushState' | 'go'>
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
      if (shown) win.history.pushState({ [key]: true }, '')
      else goBack(win.history)
    },
    dispose: () => win.removeEventListener('popstate', onPop),
  }
}

// Whether a history entry's state is the `key` layer's.
export const isOwn = (state: unknown, key: string): boolean =>
  typeof state === 'object' && state !== null && (state as Record<string, unknown>)[key] === true
