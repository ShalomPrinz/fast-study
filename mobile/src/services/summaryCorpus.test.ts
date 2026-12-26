import { describe, expect, it } from 'vitest'
import { createFakeGateway, failure, json, type FakeRoute } from './fakeGateway'
import { createGateway, type Gateway } from './gateway'
import { summariesPath, textPath, type LibraryCourse } from './library'
import { createSummaryCorpus } from './summaryCorpus'

// A course with one lecture, whose summary was written at `mtime`; none with null.
const course = (name: string, mtime: number | null = 1): LibraryCourse => ({
  name,
  lectures: [
    {
      course: name,
      name: 'L1',
      kind: 'lecture',
      hasSummary: mtime !== null,
      pdf: null,
      text: mtime === null ? null : { size: 1, mtime },
      driveUrl: null,
    },
  ],
  recitations: [],
})

const summary =
  (content: string): FakeRoute =>
  () =>
    json({ summaries: [{ name: 'L1', kind: 'lecture', content }] })

const pathOf = (name: string) => textPath({ course: name, name: 'L1', kind: 'lecture' })

function setup(answers: Record<string, FakeRoute>) {
  const fake = createFakeGateway({
    routes: Object.fromEntries(
      Object.keys(answers).map((name) => [
        `GET ${summariesPath(name)}`,
        (request: Request) => answers[name](request),
      ]),
    ),
  })
  let gateway: Gateway | null = createGateway({
    baseUrl: 'https://pc:1',
    token: 't',
    fetch: fake.fetch,
  })
  const corpus = createSummaryCorpus({ gateway: () => gateway })
  return {
    answers,
    corpus,
    // The courses asked for since the last look.
    asked: () =>
      fake.requests.splice(0).map((r) => decodeURIComponent(new URL(r.url).pathname.split('/')[3])),
    text: (name: string) => corpus.state().texts.get(pathOf(name)),
    drop: () => (gateway = null),
    offline: () => (fake.offline = true),
  }
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 5))

describe('createSummaryCorpus', () => {
  it('reads each course that has a summary once, as displayed text', async () => {
    const { corpus, asked, text } = setup({ A: summary('**a**'), B: summary('b') })
    expect(corpus.state().status).toBe('loading')
    corpus.load([course('A'), course('B'), course('C', null)])
    await settled()
    expect(corpus.state().status).toBe('ready')
    expect([text('A'), text('B')]).toEqual(['a', 'b'])
    corpus.load([course('A'), course('B'), course('C', null)])
    await settled()
    expect(asked()).toEqual(['A', 'B'])
  })

  it('reads a changed course again, its old text searchable meanwhile, and drops one that left', async () => {
    const { answers, corpus, asked, text } = setup({ A: summary('old'), B: summary('b') })
    corpus.load([course('A'), course('B')])
    await settled()
    asked()
    answers.A = summary('new')
    corpus.load([course('A', 2)])
    expect(corpus.state().status).toBe('loading')
    expect([text('A'), text('B')]).toEqual(['old', undefined])
    await settled()
    expect(text('A')).toBe('new')
    expect(asked()).toEqual(['A'])
  })

  it('follows a newer tree that comes during a read, with no second read beside it', async () => {
    const { corpus, asked } = setup({ A: summary('a'), B: summary('b') })
    corpus.load([course('A')])
    corpus.load([course('A'), course('B')])
    await settled()
    expect(asked()).toEqual(['A', 'B'])
    expect(corpus.state().status).toBe('ready')
  })

  it('goes on past a course that fails, and reads only that one on the next load', async () => {
    const { answers, corpus, asked, text } = setup({
      A: () => failure(400, 'summary_io_failed'),
      B: summary('b'),
    })
    corpus.load([course('A'), course('B')])
    await settled()
    expect(corpus.state().status).toBe('failed')
    expect(text('B')).toBe('b')
    asked()
    answers.A = summary('a')
    corpus.load([course('A'), course('B')])
    await settled()
    expect(asked()).toEqual(['A'])
    expect(corpus.state().status).toBe('ready')
  })

  it('stops the round when the session ends', async () => {
    const { corpus, asked, offline, drop } = setup({
      A: () => failure(401, 'gateway_unauthorized'),
      B: summary('b'),
    })
    corpus.load([course('A'), course('B')])
    await settled()
    expect(asked()).toEqual(['A'])
    expect(corpus.state().status).toBe('failed')
    offline()
    corpus.load([course('B')])
    await settled()
    expect(corpus.state().status).toBe('failed')
    drop()
    corpus.load([course('B')])
    expect(corpus.state().status).toBe('failed')
  })

  it('tries again after a read that failed while a newer list came', async () => {
    const { answers, corpus, asked } = setup({
      A: () => {
        answers.A = summary('a')
        return failure(401, 'gateway_unauthorized')
      },
    })
    corpus.load([course('A')])
    // The phone reconnected: the same tree again, while the old connection's read is still out.
    corpus.load([course('A')])
    await settled()
    expect(asked()).toEqual(['A', 'A'])
    expect(corpus.state().status).toBe('ready')
  })

  it('says an older computer is outdated after one request, until it answers', async () => {
    const { answers, corpus, asked } = setup({
      A: () => failure(403, 'gateway_route_refused'),
      B: summary('b'),
    })
    corpus.load([course('A'), course('B')])
    await settled()
    expect(corpus.state().status).toBe('outdated')
    expect(asked()).toEqual(['A'])
    corpus.load([course('A'), course('B')])
    expect(corpus.state().status).toBe('outdated')
    await settled()
    answers.A = summary('a')
    corpus.load([course('A'), course('B')])
    await settled()
    expect(corpus.state().status).toBe('ready')
  })
})
