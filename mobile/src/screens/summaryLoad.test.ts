import { describe, expect, it } from 'vitest'
import { GatewayError } from '@/services/gateway'
import { summaryFailure } from './summaryLoad'

describe('summaryFailure', () => {
  it('reads a PDF the desktop no longer has as missing', () => {
    expect(summaryFailure(new GatewayError('gone', 'file_not_found'))).toBe('missing')
  })

  it('reads any other failure as one to retry', () => {
    expect(summaryFailure(new GatewayError('down', 'gateway_offline'))).toBe('failed')
    expect(summaryFailure(new Error('pdf.js broke'))).toBe('failed')
  })
})
