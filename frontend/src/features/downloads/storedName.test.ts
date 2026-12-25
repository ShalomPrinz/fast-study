import { describe, it, expect } from 'vitest'
import { storedName } from './storedName'

describe('storedName', () => {
  it('drops the characters a folder name cannot hold, and trims', () => {
    expect(storedName(' Lecture 5? ')).toBe('Lecture 5')
    expect(storedName('a<b>c:d"e/f\\g|h*i\u0001')).toBe('abcdefghi')
  })

  it("trims what Python's strip() trims, not what trim() does", () => {
    expect(storedName('\uFEFFa\uFEFF')).toBe('\uFEFFa\uFEFF')
    expect(storedName('\x85a\x85')).toBe('a')
    expect(storedName('\x1c\x1d a \x1e\x1f')).toBe('a')
  })

  it('caps at 80 code points, not UTF-16 units', () => {
    expect(storedName('𝒳'.repeat(81))).toBe('𝒳'.repeat(80))
  })

  it('strips trailing dots and spaces, after the cap too', () => {
    expect(storedName('Intro. . ')).toBe('Intro')
    expect(storedName(`${'a'.repeat(79)} b`)).toBe('a'.repeat(79))
  })

  it('defuses a reserved device name before the first dot', () => {
    expect(storedName('con')).toBe('con_')
    expect(storedName('COM1.txt')).toBe('COM1_.txt')
    expect(storedName('nul .a')).toBe('nul _.a')
    expect(storedName('console')).toBe('console')
  })

  it('answers null when no legal character is left', () => {
    expect(storedName(' ?*. ')).toBeNull()
  })
})
