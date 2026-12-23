import { beforeEach, describe, expect, it, vi } from 'vitest'
import { lectureFileName, NO_PDF_APP, openPdfElsewhere } from './openPdf'

const native = vi.hoisted(() => ({
  calls: [] as { data: string; name: string }[],
  reject: null as null | { code: string },
}))
vi.mock('./native', () => ({
  Companion: {
    openPdf: async (options: { data: string; name: string }) => {
      native.calls.push(options)
      if (native.reject) throw Object.assign(new Error('no'), native.reject)
    },
  },
}))

beforeEach(() => {
  native.calls = []
  native.reject = null
})

describe('lectureFileName', () => {
  it('names the file after the lecture', () => {
    expect(lectureFileName('הרצאה 3', 'pdf')).toBe('הרצאה 3.pdf')
  })

  it('drops characters a file name cannot hold', () => {
    expect(lectureFileName(' a/b\\c:d*e?f"g<h>i|j\u0001 ', 'pdf')).toBe('abcdefghij.pdf')
  })

  it('falls back to a plain name when nothing is left', () => {
    expect(lectureFileName(' /?. ', 'pdf')).toBe('summary.pdf')
  })
})

describe('openPdfElsewhere', () => {
  it('hands the PDF bytes, base64, and its name to the native side', async () => {
    const bytes = new Uint8Array(70_000).map((_, i) => i % 256)
    expect(await openPdfElsewhere(async () => new Blob([bytes]), 'L1')).toBe('opened')
    expect(native.calls).toHaveLength(1)
    expect(native.calls[0].name).toBe('L1.pdf')
    expect(Buffer.from(native.calls[0].data, 'base64')).toEqual(Buffer.from(bytes))
  })

  it('reads a phone with no PDF app as its own outcome', async () => {
    native.reject = { code: NO_PDF_APP }
    expect(await openPdfElsewhere(async () => new Blob(['%PDF']), 'L1')).toBe('no_app')
  })

  it('reads any other failure as one', async () => {
    native.reject = { code: 'write_failed' }
    expect(await openPdfElsewhere(async () => new Blob(['%PDF']), 'L1')).toBe('failed')
  })
  it('reads a PDF that could not be read as a failed open, opening nothing', async () => {
    const read = async (): Promise<Blob> => {
      throw new Error('offline')
    }
    expect(await openPdfElsewhere(read, 'L1')).toBe('failed')
    expect(native.calls).toHaveLength(0)
  })
})
