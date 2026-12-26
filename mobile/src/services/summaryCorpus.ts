import { useSyncExternalStore } from 'react'
import type { CourseSummary } from '@/types'
import type { Connection } from './connection'
import { GatewayError, SESSION_ENDING } from './gateway'
import { summariesPath, textPath, type LibraryCourse } from './library'
import { displayText } from './search'

// The text of every summary on the computer, for the Home search: read a course at a time and kept in
// memory for this run of the app, one course read again only when its summaries changed.

export interface Corpus {
  // `failed`: some course could not be read. `outdated`: the computer's FastStudy has no such route.
  status: 'loading' | 'ready' | 'failed' | 'outdated'
  // Displayed text by the lecture's `textPath`; a changed course keeps its old text until read again.
  texts: ReadonlyMap<string, string>
}

export interface SummaryCorpus {
  state(): Corpus
  subscribe(listener: () => void): () => void
  // Reads what is missing for these courses, as the tree lists them; a later call replaces the list.
  load(courses: LibraryCourse[]): void
}

// Which summaries a course has, and which write of each; empty with none.
function signatureOf({ lectures, recitations }: LibraryCourse): string {
  return [...lectures, ...recitations]
    .filter((lecture) => lecture.hasSummary)
    .map((lecture) => `${textPath(lecture)} ${lecture.text?.size} ${lecture.text?.mtime}`)
    .join('\n')
}

export function createSummaryCorpus(connection: Pick<Connection, 'gateway'>): SummaryCorpus {
  let state: Corpus = { status: 'loading', texts: new Map() }
  const listeners = new Set<() => void>()
  // The signature of each course that has a summary, by its name.
  let wanted = new Map<string, string>()
  const held = new Map<string, { signature: string; texts: [path: string, text: string][] }>()
  let reading = false
  // A list came while one was being read.
  let again = false

  function set(status: Corpus['status']) {
    for (const course of held.keys()) if (!wanted.has(course)) held.delete(course)
    state = { status, texts: new Map([...held.values()].flatMap(({ texts }) => texts)) }
    for (const listener of listeners) listener()
  }

  // Goes by `wanted` as it is after each course, so a newer tree that arrives meanwhile is followed.
  async function readMissing(): Promise<Corpus['status']> {
    const failed = new Map<string, string>()
    for (;;) {
      const missing = [...wanted].filter(([course, sign]) => held.get(course)?.signature !== sign)
      if (missing.length === 0) return 'ready'
      const gateway = connection.gateway()
      const next = missing.find(([course, signature]) => failed.get(course) !== signature)
      if (!gateway || !next) return 'failed'
      // An older computer stays `outdated` until it answers.
      if (state.status === 'ready' || state.status === 'failed') set('loading')
      const [course, signature] = next
      try {
        const { summaries } = await gateway.get<{ summaries: CourseSummary[] }>(
          summariesPath(course),
        )
        const texts = summaries.map(({ name, kind, content }): [string, string] => [
          textPath({ course, name, kind }),
          displayText(content),
        ])
        held.set(course, { signature, texts })
        set('loading')
      } catch (err) {
        const code = err instanceof GatewayError ? err.code : ''
        if (code === 'gateway_route_refused') return 'outdated'
        if (SESSION_ENDING.includes(code)) return 'failed'
        failed.set(course, signature)
      }
    }
  }

  // What failed is tried once more for a list that came meanwhile: the connection may be a new one.
  async function read() {
    reading = true
    let status: Corpus['status']
    do {
      again = false
      status = await readMissing()
    } while (again)
    reading = false
    set(status)
  }

  return {
    state: () => state,

    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },

    load(courses) {
      wanted = new Map(
        courses
          .map((course): [string, string] => [course.name, signatureOf(course)])
          .filter(([, signature]) => signature !== ''),
      )
      again = true
      if (!reading) void read()
    },
  }
}

export function useCorpus(corpus: SummaryCorpus): Corpus {
  return useSyncExternalStore(corpus.subscribe, corpus.state)
}
