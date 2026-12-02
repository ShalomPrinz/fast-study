import { beforeEach, describe, expect, it } from 'vitest'
import {
  HEALTHY,
  bannerVisible,
  canRestartServices,
  dismissServiceDown,
  nextHealth,
  reportConnectionError,
  reportServiceAnswered,
  reportServiceStopped,
  restartNeedsConfirm,
  serviceDownShown,
} from './serviceHealth'

beforeEach(dismissServiceDown)

describe('banner visibility', () => {
  it('shows on a connection error', () => {
    reportConnectionError('db', false)
    expect(serviceDownShown()).toBe(true)
  })
  it('stays hidden for a connection error during the quiet window', () => {
    reportConnectionError('db', true)
    expect(serviceDownShown()).toBe(false)
  })
  it('shows on a stopped push even when connections are quiet', () => {
    reportServiceStopped()
    expect(serviceDownShown()).toBe(true)
  })
  it('comes back after a dismissal on the next report', () => {
    reportServiceStopped()
    dismissServiceDown()
    expect(serviceDownShown()).toBe(false)
    reportConnectionError('db', false)
    expect(serviceDownShown()).toBe(true)
  })
})

describe('an answer clears the banner', () => {
  it('hides it when the failed service answers', () => {
    reportConnectionError('db', false)
    reportServiceAnswered('db')
    expect(serviceDownShown()).toBe(false)
  })
  it('keeps it while another service is still failing', () => {
    reportConnectionError('db', false)
    reportConnectionError('be', false)
    reportServiceAnswered('db')
    expect(serviceDownShown()).toBe(true)
    reportServiceAnswered('be')
    expect(serviceDownShown()).toBe(false)
  })
  it('ignores an answer from a service that never failed', () => {
    reportConnectionError('db', false)
    reportServiceAnswered('be')
    expect(serviceDownShown()).toBe(true)
  })
  it('does not clear a stopped push, which is a fact about an exited process', () => {
    reportServiceStopped()
    reportServiceAnswered('db')
    expect(serviceDownShown()).toBe(true)
  })
})

describe('nextHealth', () => {
  it('returns the same state for a no-op so nothing re-notifies', () => {
    expect(nextHealth(HEALTHY, { kind: 'answered', service: 'db' })).toBe(HEALTHY)
    const f = nextHealth(HEALTHY, { kind: 'failed', service: 'db' })
    expect(nextHealth(f, { kind: 'failed', service: 'db' })).toBe(f)
  })
  it('dismissal clears every failure and the stopped flag', () => {
    const h = nextHealth(nextHealth(HEALTHY, { kind: 'failed', service: 'db' }), {
      kind: 'stopped',
    })
    expect(bannerVisible(nextHealth(h, { kind: 'dismissed' }))).toBe(false)
  })
})

describe('canRestartServices', () => {
  const open = { file: async () => {}, external: async () => {} }
  it('is false without a bridge or without services', () => {
    expect(canRestartServices(undefined)).toBe(false)
    expect(canRestartServices({ open })).toBe(false)
  })
  it('is true when the bridge carries services.restart', () => {
    expect(
      canRestartServices({ open, services: { onStopped: () => () => {}, restart: () => {} } }),
    ).toBe(true)
  })
})

describe('restartNeedsConfirm', () => {
  const idle = { pipeline: false, downloadJobs: false, sectionRuns: false }
  it('does not ask when nothing runs', () => expect(restartNeedsConfirm(idle)).toBe(false))
  it.each(['pipeline', 'downloadJobs', 'sectionRuns'] as const)('asks when %s is live', (k) =>
    expect(restartNeedsConfirm({ ...idle, [k]: true })).toBe(true),
  )
})
