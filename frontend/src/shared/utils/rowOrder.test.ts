import { describe, it, expect } from 'vitest'
import { arrowsShown, movedOrder } from './rowOrder'

describe('movedOrder', () => {
  it('swaps a row with its neighbour and stays put at the ends', () => {
    expect(movedOrder(['a', 'b', 'c'], 1, -1)).toEqual(['b', 'a', 'c'])
    expect(movedOrder(['a', 'b', 'c'], 1, 1)).toEqual(['a', 'c', 'b'])
    expect(movedOrder(['a', 'b'], 0, -1)).toEqual(['a', 'b'])
    expect(movedOrder(['a', 'b'], 1, 1)).toEqual(['a', 'b'])
  })
})

describe('arrowsShown', () => {
  it('hides the up arrow on the top row and the down arrow on the bottom row', () => {
    expect(arrowsShown(0, 3)).toEqual({ up: false, down: true })
    expect(arrowsShown(1, 3)).toEqual({ up: true, down: true })
    expect(arrowsShown(2, 3)).toEqual({ up: true, down: false })
    expect(arrowsShown(0, 1)).toEqual({ up: false, down: false })
  })
})
