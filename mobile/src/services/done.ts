import { useSyncExternalStore } from 'react'
import type { Course } from '@/types'
import { touches, type Connection } from './connection'
import { GatewayError, SESSION_ENDING, type Gateway } from './gateway'
import { lecturePath, type LectureId } from './library'

// The lectures the user finished: the computer's marks as last read, under this phone's own changes until
// the computer has them. So a tap shows at once, also with the computer off, and the last tap wins.

const KEY = 'doneMarks'

export const donePath = (lecture: LectureId) => lecturePath(lecture, 'done')

export interface Marks {
  // The `donePath` of each lecture the computer has as done.
  done: ReadonlySet<string>
  // This phone's changes the computer has not confirmed.
  unsent: ReadonlyMap<string, boolean>
}

export function isDone({ done, unsent }: Marks, lecture: LectureId): boolean {
  const path = donePath(lecture)
  return unsent.get(path) ?? done.has(path)
}

// Where the user is in lectures listed in order: the first not done, whatever is done after it, as on the
// desktop's course page; null once all are.
export function currentOf<T extends LectureId>(marks: Marks, lectures: T[]): T | null {
  return lectures.find((lecture) => !isDone(marks, lecture)) ?? null
}

export interface DoneMarks {
  state(): Marks
  subscribe(listener: () => void): () => void
  toggle(lecture: LectureId): void
  // Called as a tree read starts; what it returns takes the tree.
  reading(): (tree: Course[]) => void
  // Sends the unsent changes on each connect and `tree` notify, until the returned stop.
  start(): () => void
}

// The computer has no such lecture any more, or is too old to take a mark: the change is dropped.
const REFUSED = ['lecture_not_found', 'gateway_route_refused']

function load(): Marks {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as {
      done?: string[]
      unsent?: [string, boolean][]
    }
    return { done: new Set(saved.done), unsent: new Map(saved.unsent) }
  } catch {
    return { done: new Set(), unsent: new Map() }
  }
}

function pathsOf(tree: Course[]): Set<string> {
  return new Set(
    tree.flatMap(({ name: course, lectures, recitations }) => [
      ...lectures.filter((l) => l.done).map((l) => donePath({ ...l, course, kind: 'lecture' })),
      ...recitations
        .filter((l) => l.done)
        .map((l) => donePath({ ...l, course, kind: 'recitation' })),
    ]),
  )
}

function put(done: Set<string>, path: string, on: boolean) {
  if (on) done.add(path)
  else done.delete(path)
}

export function createDoneMarks(
  connection: Pick<Connection, 'gateway' | 'subscribe' | 'onNotify'>,
): DoneMarks {
  let state = load()
  const listeners = new Set<() => void>()
  // Every change the computer took, in order: a tree read begun before one may not hold it.
  const taken: [path: string, done: boolean][] = []
  let sending = false
  let again = false

  function set(next: Marks) {
    state = next
    try {
      const saved = { done: [...next.done], unsent: [...next.unsent] }
      localStorage.setItem(KEY, JSON.stringify(saved))
    } catch {
      // a closed store keeps the marks only for this run of the app
    }
    for (const listener of listeners) listener()
  }

  function settle(path: string, sent: boolean, accepted: boolean) {
    const unsent = new Map(state.unsent)
    // Tapped again meanwhile: that newer change is still to send.
    if (unsent.get(path) === sent) unsent.delete(path)
    const done = new Set(state.done)
    if (accepted) {
      taken.push([path, sent])
      put(done, path, sent)
    }
    set({ done, unsent })
  }

  // One at a time, so a quick second tap cannot overtake the first on the wire.
  async function sendAll() {
    const failed = new Map<string, boolean>()
    for (;;) {
      const gateway = connection.gateway()
      const next = [...state.unsent].find(([path, done]) => failed.get(path) !== done)
      if (!gateway || !next) return
      const [path, done] = next
      try {
        await gateway.send(done ? 'PUT' : 'DELETE', path)
        settle(path, done, true)
      } catch (err) {
        const code = err instanceof GatewayError ? err.code : ''
        if (SESSION_ENDING.includes(code)) return
        // Any other failure is tried again at the next send.
        if (REFUSED.includes(code)) settle(path, done, false)
        else failed.set(path, done)
      }
    }
  }

  async function send() {
    again = true
    if (sending) return
    sending = true
    while (again) {
      again = false
      await sendAll()
    }
    sending = false
  }

  return {
    state: () => state,

    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },

    toggle(lecture) {
      const unsent = new Map(state.unsent).set(donePath(lecture), !isDone(state, lecture))
      set({ ...state, unsent })
      void send()
    },

    reading() {
      const begun = taken.length
      return (tree) => {
        const done = pathsOf(tree)
        for (const [path, on] of taken.slice(begun)) put(done, path, on)
        const same = done.size === state.done.size && [...done].every((p) => state.done.has(p))
        if (!same) set({ ...state, done })
      }
    },

    start() {
      let last: Gateway | null = null
      const connected = () => {
        const gateway = connection.gateway()
        if (gateway === last) return
        last = gateway
        if (gateway) void send()
      }
      connected()
      const stops = [
        connection.subscribe(connected),
        connection.onNotify((data) => {
          if (touches(data, 'tree')) void send()
        }),
      ]
      return () => stops.forEach((stop) => stop())
    },
  }
}

export function useMarks(marks: DoneMarks): Marks {
  return useSyncExternalStore(marks.subscribe, marks.state)
}
