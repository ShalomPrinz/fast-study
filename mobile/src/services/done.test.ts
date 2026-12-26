import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Course } from '@/types'
import { createDoneMarks, currentOf, donePath, isDone } from './done'
import { createFakeGateway, failure, type FakeRoute } from './fakeGateway'
import { createGateway, type Gateway } from './gateway'
import type { LectureId } from './library'

const local = new Map<string, string>()
beforeEach(() => {
  local.clear()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => local.get(key) ?? null,
    setItem: (key: string, value: string) => void local.set(key, value),
  })
})

const ONE: LectureId = { course: 'Calc 1', name: 'L1', kind: 'lecture' }
const TWO: LectureId = { course: 'Calc 1', name: 'R1', kind: 'recitation' }

const treeOf = (...done: LectureId[]) =>
  [
    {
      name: 'Calc 1',
      lectures: [{ name: 'L1', done: done.includes(ONE) }],
      recitations: [{ name: 'R1', done: done.includes(TWO) }],
    },
  ] as unknown as Course[]

const noContent = () => new Response(null, { status: 204 })

// A phone on a computer whose done routes answer `answer`; `connect` and `drop` move it on and off line.
function setup(answer: FakeRoute = noContent) {
  const wire: string[] = []
  const route: FakeRoute = (request) => {
    const { pathname, search } = new URL(request.url)
    wire.push(`${request.method} ${pathname}${search}`)
    return answer(request)
  }
  const paths = [ONE, TWO].map((lecture) => donePath(lecture).split('?')[0])
  const fake = createFakeGateway({
    routes: Object.fromEntries(
      paths.flatMap((path) => [
        [`PUT ${path}`, route],
        [`DELETE ${path}`, route],
      ]),
    ),
  })
  let gateway: Gateway | null = null
  const states = new Set<() => void>()
  const notifies = new Set<(data: string) => void>()
  const connection = {
    gateway: () => gateway,
    subscribe: (listener: () => void) => (states.add(listener), () => states.delete(listener)),
    onNotify: (listener: (data: string) => void) => (
      notifies.add(listener),
      () => notifies.delete(listener)
    ),
  }
  const move = (next: Gateway | null) => {
    gateway = next
    states.forEach((listener) => listener())
  }
  return {
    fake,
    wire,
    connection,
    connect: () => move(createGateway({ baseUrl: 'https://pc:1', token: 't', fetch: fake.fetch })),
    drop: () => move(null),
    notify: (data = '{"topics":["tree"]}') => notifies.forEach((listener) => listener(data)),
  }
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 5))

describe('createDoneMarks', () => {
  it("shows the tree's marks, recitations apart from lectures", () => {
    const marks = createDoneMarks(setup().connection)
    marks.reading()(treeOf(TWO))
    expect([ONE, TWO].map((l) => isDone(marks.state(), l))).toEqual([false, true])
  })

  it('shows a tap at once and sends it, marking and clearing', async () => {
    const { wire, connection, connect } = setup()
    connect()
    const marks = createDoneMarks(connection)
    marks.toggle(TWO)
    expect(isDone(marks.state(), TWO)).toBe(true)
    await settled()
    marks.toggle(TWO)
    expect(isDone(marks.state(), TWO)).toBe(false)
    await settled()
    expect(wire).toEqual([`PUT ${donePath(TWO)}`, `DELETE ${donePath(TWO)}`])
    expect(marks.state().unsent.size).toBe(0)
  })

  it('keeps a change made offline over a restart, and sends the last tap once connected', async () => {
    const { wire, connection, connect } = setup()
    const before = createDoneMarks(connection)
    before.reading()(treeOf(TWO))
    before.toggle(ONE)
    before.toggle(TWO)
    before.toggle(TWO)
    before.toggle(TWO)
    await settled()

    const marks = createDoneMarks(connection)
    const stop = marks.start()
    expect([ONE, TWO].map((l) => isDone(marks.state(), l))).toEqual([true, false])
    connect()
    // The computer's tree does not have the changes yet, which does not undo them here.
    marks.reading()(treeOf(TWO))
    expect([ONE, TWO].map((l) => isDone(marks.state(), l))).toEqual([true, false])
    await settled()
    expect(wire).toEqual([`PUT ${donePath(ONE)}`, `DELETE ${donePath(TWO)}`])
    expect([ONE, TWO].map((l) => isDone(marks.state(), l))).toEqual([true, false])
    expect(marks.state().unsent.size).toBe(0)
    stop()
  })

  it('keeps the order of quick taps on the wire', async () => {
    const { wire, connection, connect } = setup()
    connect()
    const marks = createDoneMarks(connection)
    marks.toggle(ONE)
    marks.toggle(ONE)
    await settled()
    expect(wire.at(-1)).toBe(`DELETE ${donePath(ONE)}`)
    expect(isDone(marks.state(), ONE)).toBe(false)
  })

  it('keeps a change the computer took during a tree read, with the rest of that tree', async () => {
    const { connection, connect } = setup()
    connect()
    const marks = createDoneMarks(connection)
    const late = marks.reading()
    marks.toggle(ONE)
    await settled()
    late(treeOf(TWO))
    expect([ONE, TWO].map((l) => isDone(marks.state(), l))).toEqual([true, true])
    marks.reading()(treeOf())
    expect(isDone(marks.state(), ONE)).toBe(false)
  })

  it('keeps a change whose send fails in transit, and sends it when the computer is back', async () => {
    const { fake, wire, connection, connect, notify } = setup()
    connect()
    const marks = createDoneMarks(connection)
    marks.start()
    fake.offline = true
    marks.toggle(ONE)
    await settled()
    expect(isDone(marks.state(), ONE)).toBe(true)
    fake.offline = false
    // What a reopened stream hands out.
    notify('{}')
    await settled()
    expect(wire).toEqual([`PUT ${donePath(ONE)}`])
    expect(marks.state().unsent.size).toBe(0)
  })

  it('drops a change to a lecture the computer no longer has', async () => {
    const { connection, connect } = setup(() => failure(404, 'lecture_not_found'))
    connect()
    const marks = createDoneMarks(connection)
    marks.toggle(ONE)
    await settled()
    expect(isDone(marks.state(), ONE)).toBe(false)
    expect(marks.state().unsent.size).toBe(0)
  })

  it('keeps one the computer failed to write, without holding back the others', async () => {
    let fails = true
    const { wire, connection, connect, drop } = setup((request) =>
      fails && request.url.includes('/L1/') ? failure(400, 'file_write_failed') : noContent(),
    )
    const marks = createDoneMarks(connection)
    marks.start()
    marks.toggle(ONE)
    marks.toggle(TWO)
    connect()
    await settled()
    expect(wire).toEqual([`PUT ${donePath(ONE)}`, `PUT ${donePath(TWO)}`])
    expect([...marks.state().unsent.keys()]).toEqual([donePath(ONE)])
    fails = false
    drop()
    connect()
    await settled()
    expect(marks.state().unsent.size).toBe(0)
  })
})

describe('currentOf', () => {
  const lectures: LectureId[] = ['L1', 'L2', 'L3'].map((name) => ({ ...ONE, name }))
  const marks = (done: number[], unsent: [number, boolean][] = []) => ({
    done: new Set(done.map((i) => donePath(lectures[i]))),
    unsent: new Map(unsent.map(([i, on]) => [donePath(lectures[i]), on])),
  })

  it('is the first lecture not done, also with later ones done', () => {
    expect(currentOf(marks([]), lectures)?.name).toBe('L1')
    expect(currentOf(marks([0, 2]), lectures)?.name).toBe('L2')
  })

  it('moves with a mark the computer does not have yet', () => {
    expect(currentOf(marks([0], [[1, true]]), lectures)?.name).toBe('L3')
    expect(currentOf(marks([0, 1, 2], [[0, false]]), lectures)?.name).toBe('L1')
  })

  it('is null once all are done, or with no lectures', () => {
    expect(currentOf(marks([0, 1, 2]), lectures)).toBeNull()
    expect(currentOf(marks([]), [])).toBeNull()
  })
})
