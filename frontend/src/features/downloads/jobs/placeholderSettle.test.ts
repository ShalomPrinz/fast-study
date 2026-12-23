import { beforeEach, describe, expect, it } from 'vitest'
import type { Course } from '@/types'
import type { DownloadJob } from '@/services/downloadServer'
import { placeholderJobs, type PlaceholderList } from '@/features/downloads/jobs/placeholders'
import { getCourseJobs, publish, publishTree } from '@/shared/contexts/DownloadJobsContext'

const job = (over: Partial<DownloadJob> = {}) =>
  ({
    id: 'j1',
    status: 'done',
    course: 'C',
    lecture: 'L1',
    kind: 'lecture',
    media: null,
    ref: null,
    ...over,
  }) as DownloadJob

const tree = (lectures: string[], assignments: string[] = []) =>
  [
    {
      name: 'C',
      lectures: lectures.map((name) => ({ name })),
      recitations: [],
      assignments: assignments.map((name) => ({ name })),
    },
  ] as unknown as Course[]

// The rows a tree list mounting now would draw.
const rows = (courses: Course[], list: PlaceholderList = 'lecture') =>
  placeholderJobs(getCourseJobs('C'), 'C', courses[0], list).map((j) => j.lecture)

beforeEach(() => {
  publish([], [])
  publishTree([])
})

describe('a done job’s placeholder', () => {
  it('does not come back when its listed target is renamed', () => {
    publishTree(tree(['L1']))
    publish([job()], [])
    publishTree(tree(['New']))
    expect(rows(tree(['New']))).toEqual([])
  })

  it('does not come back when its target is deleted, the tree arriving after the job', () => {
    publish([job()], [])
    publishTree(tree(['L1']))
    publishTree(tree([]))
    publish([job()], [])
    expect(rows(tree([]))).toEqual([])
  })

  it('shows until the tree lists the target', () => {
    publishTree(tree([]))
    publish([job()], [])
    expect(rows(tree([]))).toEqual(['L1'])
  })

  it('is settled by a listing no tree list was mounted to see', () => {
    publish([job()], [])
    publishTree(tree(['L1']))
    publishTree(tree(['New']))
    expect(rows(tree(['New']))).toEqual([])
  })

  it('never shows for a job already done in the first snapshot', () => {
    publish([job()], [], true)
    expect(rows(tree([]))).toEqual([])
  })

  it('is not settled by a listing while the job still runs', () => {
    publishTree(tree(['L1']))
    publish([job({ status: 'running' })], [], true)
    publishTree(tree(['New']))
    expect(rows(tree(['New']))).toEqual(['L1'])
    publish([job()], [])
    expect(rows(tree(['New']))).toEqual(['L1'])
  })

  it('forgets an id that left /jobs', () => {
    publish([job()], [], true)
    publish([], [])
    publish([job()], [])
    expect(rows(tree([]))).toEqual(['L1'])
  })

  it('covers an assignment', () => {
    const a = job({ media: 'assignment', lecture: 'HW1' })
    publishTree(tree([], ['HW1']))
    publish([a], [])
    publishTree(tree([], ['HW2']))
    expect(rows(tree([], ['HW2']), 'assignment')).toEqual([])
  })
})
