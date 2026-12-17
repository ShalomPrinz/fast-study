import { describe, expect, it } from 'vitest'
import { countdownText, hasNewPhone, secondsLeft, sortPhones } from './pairing'

const phone = (id: string, pairedAt = 0) => ({ id, name: id, pairedAt, lastSeen: pairedAt })

describe('secondsLeft', () => {
  it('rounds up, so the last partial second still counts, and never goes below zero', () => {
    expect(secondsLeft(10_000, 0)).toBe(10)
    expect(secondsLeft(10_000, 9_001)).toBe(1)
    expect(secondsLeft(10_000, 10_000)).toBe(0)
    expect(secondsLeft(10_000, 12_000)).toBe(0)
  })
})

describe('countdownText', () => {
  it('reads minutes and zero-padded seconds', () => {
    expect(countdownText(300)).toBe('5:00')
    expect(countdownText(299)).toBe('4:59')
    expect(countdownText(9)).toBe('0:09')
    expect(countdownText(-3)).toBe('0:00')
  })
})

describe('hasNewPhone', () => {
  it('is true only for an id that was not paired when the pairing opened', () => {
    expect(hasNewPhone(['a'], [phone('a')])).toBe(false)
    expect(hasNewPhone(['a'], [phone('a'), phone('b')])).toBe(true)
    expect(hasNewPhone([], [phone('b')])).toBe(true)
    // A revoke during the pairing shrinks the list; that is no scan.
    expect(hasNewPhone(['a', 'b'], [phone('a')])).toBe(false)
  })
})

describe('sortPhones', () => {
  it('puts the newest pairing first without touching its input', () => {
    const input = [phone('old', 1), phone('new', 3), phone('mid', 2)]
    expect(sortPhones(input).map((p) => p.id)).toEqual(['new', 'mid', 'old'])
    expect(input.map((p) => p.id)).toEqual(['old', 'new', 'mid'])
  })
})
