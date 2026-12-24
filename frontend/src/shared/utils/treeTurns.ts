export interface Sides {
  runner: boolean
  tree: boolean
}

// `treeSettled` is how a read ends its turn, ahead of whatever else it still waits for.
type Read = (sides: Sides, treeSettled: () => void) => Promise<void>

// A read out this long stops holding back the next one, so a hung request cannot freeze the view.
export const STUCK_MS = 10_000

// Runs one tree-carrying read at a time: overlapping full reads slow each other down several-fold. Calls made
// meanwhile share one follow-up, sent once its /tree settles, so it sees every change that asked for it.
export function createTreeTurns() {
  let current: Promise<void> | null = null
  let queued: { sides: Sides; read: Read; done: Promise<void> } | null = null

  function start(sides: Sides, read: Read): Promise<void> {
    let end!: () => void
    const ended = new Promise<void>((resolve) => (end = resolve))
    const timer = setTimeout(end, STUCK_MS)
    const turn = ended.then(() => {
      clearTimeout(timer)
      if (current === turn) current = null
    })
    current = turn
    return read(sides, end)
  }

  return {
    /** Whether a follow-up is waiting its turn, so the read before it does not have the last word. */
    waiting: () => queued !== null,
    /** Settles with the read that covers this call: its own, or the shared follow-up. */
    request(sides: Sides, read: Read): Promise<void> {
      if (queued) {
        // A lone /status joins too: ahead of the waiting tree it would show beside a stale listing.
        queued.sides = {
          runner: queued.sides.runner || sides.runner,
          tree: true,
        }
        queued.read = read
        return queued.done
      }
      if (!sides.tree) return read(sides, () => {})
      if (!current) return start(sides, read)
      const next = { sides, read, done: Promise.resolve() }
      next.done = current.then(() => {
        queued = null
        return start(next.sides, next.read)
      })
      queued = next
      return next.done
    },
  }
}
