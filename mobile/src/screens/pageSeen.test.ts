import { expect, it } from 'vitest'
import { isNearNow } from './pageSeen'

const crossings = (...near: boolean[]) => near.map((isIntersecting) => ({ isIntersecting }))

it('goes by the newest crossing when a fast scroll delivers several at once', () => {
  expect(isNearNow(crossings(false, true))).toBe(true)
  expect(isNearNow(crossings(true, false))).toBe(false)
})

it('reads a single crossing as it is', () => {
  expect(isNearNow(crossings(true))).toBe(true)
})
