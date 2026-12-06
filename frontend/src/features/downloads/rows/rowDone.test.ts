import { describe, it, expect } from 'vitest'
import type { Item } from '@/services/autoDownloader'
import { inCourseCount } from './rowDone'

const item = (ref: string, expandable = false) => ({ ref, expandable }) as Item

describe('inCourseCount', () => {
  const done = new Set(['a', 'c', 'x'])
  const isDone = (i: Item) => done.has(i.ref)

  it('counts done plain rows', () => {
    expect(inCourseCount([item('a'), item('b'), item('c')], () => null, isDone)).toBe(2)
  })

  it('counts a fetched playlist by its done children, not itself', () => {
    const kids = [item('x'), item('y')]
    const childrenOf = (ref: string) => (ref === 'p' ? kids : null)
    expect(inCourseCount([item('p', true), item('a')], childrenOf, isDone)).toBe(2)
  })

  it('counts an unfetched playlist as nothing', () => {
    expect(
      inCourseCount(
        [item('p', true)],
        () => null,
        () => true,
      ),
    ).toBe(0)
  })
})
