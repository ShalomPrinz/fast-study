// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useState, useEffect } from 'react'
import {
  PAGE_SIZE,
  applySearchChange,
  forgetSearch,
  recallSearch,
  rememberSearch,
  type SearchMemory,
} from './searchMemory'

// Mirrors SearchView's wiring: state seeded from the store, written back on every change.
function useSearchState() {
  const [s, setS] = useState(recallSearch)
  useEffect(() => rememberSearch(s), [s])
  return [s, (patch: Partial<SearchMemory>) => setS((p) => applySearchChange(p, patch))] as const
}

afterEach(forgetSearch)

describe('search memory', () => {
  it('survives an unmount and remount without resetting the page', () => {
    const first = renderHook(useSearchState)
    act(() => first.result.current[1]({ query: 'abc', wholeWord: true }))
    act(() => first.result.current[1]({ shown: 40, expanded: new Set(['lecture:L1']) }))
    first.unmount()

    const second = renderHook(useSearchState)
    const [s] = second.result.current
    expect(s.query).toBe('abc')
    expect(s.wholeWord).toBe(true)
    expect(s.shown).toBe(40)
    expect([...s.expanded]).toEqual(['lecture:L1'])
  })

  it('a changed query resets shown and expanded', () => {
    const { result } = renderHook(useSearchState)
    act(() => result.current[1]({ query: 'a', shown: 40, expanded: new Set(['x']) }))
    expect(result.current[0].shown).toBe(PAGE_SIZE)
    expect(result.current[0].expanded.size).toBe(0)
  })

  it('a filter toggle resets, an unchanged value does not', () => {
    const base: SearchMemory = { ...recallSearch(), shown: 40, expanded: new Set(['x']) }
    expect(applySearchChange(base, { includeLectures: false }).shown).toBe(PAGE_SIZE)
    expect(applySearchChange(base, { includeLectures: true }).shown).toBe(40)
  })
})
