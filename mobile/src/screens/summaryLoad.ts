import { GatewayError } from '@/services/gateway'

// `unreadable`: fetched, but pdf.js could not draw it here (an old WebView); the file still opens elsewhere.
export type Summary = { blob: Blob; unreadable?: true } | 'loading' | 'missing' | 'failed'

// A summary read that failed: a PDF the desktop no longer has reads as missing, anything else as a retry.
export function summaryFailure(err: unknown): 'missing' | 'failed' {
  return err instanceof GatewayError && err.code === 'file_not_found' ? 'missing' : 'failed'
}

// A draw that failed keeps the fetched file, so Open in another app stays; a retry would fail the same way.
export function summaryUnreadable(summary: Summary): Summary {
  return typeof summary === 'object' ? { blob: summary.blob, unreadable: true } : summary
}
