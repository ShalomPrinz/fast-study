import { describe, expect, it } from 'vitest'
import { GatewayError } from '@/services/gateway'
import { summaryFailure, summaryUnreadable } from './summaryLoad'

describe('summaryFailure', () => {
  it('reads a PDF the desktop no longer has as missing', () => {
    expect(summaryFailure(new GatewayError('gone', 'file_not_found'))).toBe('missing')
  })

  it('reads any other failure as one to retry', () => {
    expect(summaryFailure(new GatewayError('down', 'gateway_offline'))).toBe('failed')
    expect(summaryFailure(new Error('pdf.js broke'))).toBe('failed')
  })
})

describe('summaryUnreadable', () => {
  it('keeps the fetched PDF when pdf.js cannot draw it, so it still opens in another app', () => {
    const blob = new Blob(['%PDF'])
    expect(summaryUnreadable({ blob })).toEqual({ blob, unreadable: true })
  })

  it('leaves a summary that was never fetched as it was', () => {
    expect(summaryUnreadable('loading')).toBe('loading')
    expect(summaryUnreadable('failed')).toBe('failed')
  })
})
