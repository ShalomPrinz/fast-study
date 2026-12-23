import { describe, expect, it } from 'vitest'
import { splitNames } from './splitNames'

describe('splitNames', () => {
  it('appends the part number to a name that has room for it', () => {
    expect(splitNames('Lecture 8')).toEqual(['Lecture 8.1', 'Lecture 8.2'])
  })

  it('shortens a name at the folder budget, as the downloader server stores it', () => {
    const base = 'א'.repeat(78)
    expect(splitNames('א'.repeat(80))).toEqual([`${base}.1`, `${base}.2`])
  })
})
