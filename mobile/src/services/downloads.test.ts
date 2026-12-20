import { describe, expect, it } from 'vitest'
import { createFakeGateway, json, sse } from './fakeGateway'
import { createGateway } from './gateway'
import {
  DOWNLOAD_EVENTS_PATH,
  JOBS_PATH,
  visibleJobs,
  watchDownloads,
  type WireJob,
} from './downloads'

function job(id: string, status: WireJob['status'], extra: Partial<WireJob> = {}): WireJob {
  return { id, status, course: 'C', lecture: 'L', startedAt: null, stalled: false, ...extra }
}

describe('visibleJobs', () => {
  it("lists active lecture downloads and this phone's own, whatever their state", () => {
    const jobs = [
      job('a', 'running'),
      job('b', 'queued'),
      job('c', 'done'),
      job('d', 'error'),
      job('e', 'running', { dest: 'folder', course: null, lecture: null }),
    ]
    expect(visibleJobs(jobs, new Set(['d'])).map((j) => j.id)).toEqual(['a', 'b', 'd'])
  })
})

describe('watchDownloads', () => {
  it('reads the list on open and on each job change, and reopens an ended stream', async () => {
    let reads = 0
    let opens = 0
    const fake = createFakeGateway({
      routes: {
        [`GET ${JOBS_PATH}`]: () => json({ boot: 'b', jobs: [job(String(++reads), 'running')] }),
        [`GET ${DOWNLOAD_EVENTS_PATH}`]: () => {
          opens++
          return sse([
            ': connected\n\n',
            'event: job:change\ndata: {}\n\n',
            'event: run:change\ndata: {}\n\n',
          ])
        },
      },
    })
    const gateway = createGateway({ baseUrl: 'https://pc:1', token: 't', fetch: fake.fetch })
    const seen: string[] = []
    const controller = new AbortController()
    watchDownloads(gateway, (jobs) => seen.push(jobs[0].id), controller.signal, 10)
    await expect.poll(() => opens).toBeGreaterThanOrEqual(2)
    controller.abort()
    // Open + job:change per stream; run:change reads nothing.
    expect(reads).toBeGreaterThanOrEqual(3)
    expect(seen.length).toBeGreaterThanOrEqual(2)
    const settled = opens
    await new Promise((r) => setTimeout(r, 40))
    expect(opens).toBe(settled)
  })
})
