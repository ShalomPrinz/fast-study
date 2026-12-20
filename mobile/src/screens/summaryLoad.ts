import { GatewayError } from '@/services/gateway'

// A summary read that failed: a PDF the desktop no longer has reads as missing, anything else as a retry.
export function summaryFailure(err: unknown): 'missing' | 'failed' {
  return err instanceof GatewayError && err.code === 'file_not_found' ? 'missing' : 'failed'
}
