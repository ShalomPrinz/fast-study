import { describe, expect, it } from 'vitest'
import { isInsideDataRoot } from './dataFolder'

describe('isInsideDataRoot', () => {
  it('matches a file under the root, on either separator and any case on Windows', () => {
    expect(isInsideDataRoot('D:\\Data\\Course\\L1\\video.mp4', 'D:\\Data')).toBe(true)
    expect(isInsideDataRoot('d:/data/Course/L1/video.mp4', 'D:\\Data')).toBe(true)
  })
  it('ignores trailing separators on the root', () => {
    expect(isInsideDataRoot('D:\\Data\\a.pdf', 'D:\\Data\\')).toBe(true)
    expect(isInsideDataRoot('/home/u/data/a.pdf', '/home/u/data/')).toBe(true)
  })
  it('does not match a sibling sharing the prefix', () => {
    expect(isInsideDataRoot('D:\\Data2\\a.pdf', 'D:\\Data')).toBe(false)
    expect(isInsideDataRoot('/home/u/data2/a.pdf', '/home/u/data')).toBe(false)
  })
  it('keeps POSIX paths case-sensitive', () => {
    expect(isInsideDataRoot('/home/u/Data/a.pdf', '/home/u/data')).toBe(false)
  })
  it('is false with no path or no root (plain browser, unread settings)', () => {
    expect(isInsideDataRoot('', 'D:\\Data')).toBe(false)
    expect(isInsideDataRoot('D:\\Data\\a.pdf', null)).toBe(false)
    expect(isInsideDataRoot('D:\\Data\\a.pdf', '')).toBe(false)
  })
})
