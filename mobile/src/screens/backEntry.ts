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

// The entries being taken off a history: `steps` to go in one move, as two back() calls in a row may
// move only once; `moving`, the moves not landed yet; and `pushes`, the layers to show once they have,
// since a move landing later would take their new entry off instead.
interface Removal {
  steps: number
  moving: number
  pushes: (() => void)[]
}
const removals = new WeakMap<BackHistory['history'], Removal>()

function goBack(win: BackHistory) {
  const removal = removals.get(win.history) ?? { steps: 0, moving: 0, pushes: [] }
  removals.set(win.history, removal)
  removal.steps++
  if (removal.steps > 1) return
  queueMicrotask(() => {
    const total = removal.steps
    removal.steps = 0
    removal.moving++
    // Added last, so every layer has seen the landing before a waiting one is pushed.
    const landed = () => {
      win.removeEventListener('popstate', landed)
      removal.moving--
      if (removal.moving > 0 || removal.steps > 0) return
      removals.delete(win.history)
      for (const push of removal.pushes) push()
    }
    win.addEventListener('popstate', landed)
    win.history.go(-total)
  })
}

export function createBackEntry(win: BackHistory, key: string, onBack: () => void): BackEntry {
  let showing = false
  let pushed = false
  const onPop = () => {
    // Not the event's own state: this layer may have been pushed since, by the one this back closed.
    if (!pushed || isOwn(win.history.state, key)) return
    pushed = false
    showing = false
    onBack()
  }
  const push = () => {
    if (!showing || pushed) return
    pushed = true
    win.history.pushState({ ...win.history.state, [key]: true }, '')
  }
  win.addEventListener('popstate', onPop)
  return {
    set(shown) {
      if (shown === showing) return
      showing = shown
      const removal = removals.get(win.history)
      if (shown && removal) removal.pushes.push(push)
      else if (shown) push()
      else if (pushed) {
        pushed = false
        goBack(win)
      }
    },
    dispose() {
      showing = false
      win.removeEventListener('popstate', onPop)
    },
  }
}

// Whether the `key` layer shows at a history entry of this state.
export const isOwn = (state: unknown, key: string): boolean =>
  typeof state === 'object' && state !== null && (state as Record<string, unknown>)[key] === true
