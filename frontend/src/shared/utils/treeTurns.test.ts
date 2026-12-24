import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTreeTurns, STUCK_MS, type Sides } from './treeTurns'

const TREE = { runner: false, tree: true }
const RUNNER = { runner: true, tree: false }
const BOTH = { runner: true, tree: true }

// Every read sent, in order, each settled by hand.
function setup() {
  const sent: {
    sides: Sides
    treeSettled: () => void
    resolve: () => void
    reject: (e: unknown) => void
  }[] = []
  const read = (sides: Sides, treeSettled: () => void) => {
    const done = new Promise<void>((resolve, reject) =>
      sent.push({ sides, treeSettled, resolve, reject }),
    )
    // Unless a test ends the turn itself, the /tree settles with the whole read.
    done.then(treeSettled, treeSettled)
    return done
  }
  const turns = createTreeTurns()
  return { sent, turns, request: (sides: Sides) => turns.request({ ...sides }, read) }
}
const flush = () => vi.advanceTimersByTimeAsync(0)

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe('createTreeTurns', () => {
  it('sends one follow-up for every call made during a read, and only once it ends', async () => {
    const { sent, turns, request } = setup()
    void request(TREE)
    const settled = vi.fn()
    void request(TREE).then(settled)
    void request(TREE).then(settled)
    await flush()
    expect(sent).toHaveLength(1)
    expect(turns.waiting()).toBe(true)

    sent[0].resolve()
    await flush()
    expect(sent).toHaveLength(2)
    expect(turns.waiting()).toBe(false)
    expect(settled).not.toHaveBeenCalled()

    sent[1].resolve()
    await flush()
    expect(settled).toHaveBeenCalledTimes(2)
    expect(sent).toHaveLength(2)
  })

  it('reads again for a call landing in the same tick the read ends', async () => {
    const { sent, request } = setup()
    void request(TREE)
    sent[0].resolve()
    void request(TREE)
    await flush()
    expect(sent).toHaveLength(2)
  })

  it('reads at once when nothing is out', async () => {
    const { sent, request } = setup()
    void request(TREE)
    sent[0].resolve()
    await flush()
    void request(BOTH)
    expect(sent.map((s) => s.sides)).toEqual([TREE, BOTH])
  })

  it('sends a lone /status at once, even with a follow-up waiting, which keeps its own sides', async () => {
    const { sent, request } = setup()
    void request(TREE)
    void request(TREE)
    void request(RUNNER)
    expect(sent.map((s) => s.sides)).toEqual([TREE, RUNNER])

    sent[0].resolve()
    await flush()
    expect(sent.map((s) => s.sides)).toEqual([TREE, RUNNER, TREE])
  })

  it('reads both sides in the follow-up when any call sharing it asked for /status', async () => {
    const { sent, request } = setup()
    void request(TREE)
    void request(BOTH)
    void request(TREE)
    sent[0].resolve()
    await flush()
    expect(sent[1].sides).toEqual(BOTH)
  })

  it('still sends the follow-up when the read fails', async () => {
    const { sent, request } = setup()
    request(TREE).catch(() => {})
    void request(TREE)
    sent[0].reject(new Error('backend down'))
    await flush()
    expect(sent).toHaveLength(2)
  })

  it("ends the turn when the /tree settles, though the read's callers still wait for the rest", async () => {
    const { sent, request } = setup()
    const first = vi.fn()
    void request(BOTH).then(first)
    void request(TREE)
    sent[0].treeSettled()
    await flush()
    expect(sent).toHaveLength(2)
    expect(first).not.toHaveBeenCalled()

    sent[0].resolve()
    await flush()
    expect(first).toHaveBeenCalled()
  })

  it('stops waiting for a hung read, whose late end does not let two later ones overlap', async () => {
    const { sent, request } = setup()
    void request(TREE)
    void request(TREE)
    await vi.advanceTimersByTimeAsync(STUCK_MS - 1)
    expect(sent).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(sent).toHaveLength(2)

    sent[0].resolve()
    await flush()
    void request(TREE)
    await flush()
    expect(sent).toHaveLength(2)
  })
})
