import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GATEWAY_OFFLINE, GatewayError } from './gateway'
import { copyText, sharePdf, shareText, studyText } from './handOver'

const native = vi.hoisted(() => ({
  shared: [] as { data: string; name: string; type: string; app?: string; pick?: boolean }[],
  copied: [] as { text: string; url?: string }[],
  fail: false,
}))
vi.mock('./native', () => {
  const into = (list: () => object[]) => async (options: object) => {
    if (native.fail) throw Object.assign(new Error('no'), { code: 'share_failed' })
    list().push(options)
  }
  return {
    Companion: { shareFile: into(() => native.shared), copyText: into(() => native.copied) },
  }
})

beforeEach(() => {
  native.shared = []
  native.copied = []
  native.fail = false
})

describe('studyText', () => {
  it('puts the prompt, then the summary in a lecture tag whose names cannot close it', () => {
    expect(studyText('P', { course: 'תשפ"ה', name: 'say "hi"' }, 'a "quoted" summary')).toBe(
      'P\n\n<lecture course="תשפ\'ה" title="say \'hi\'">\na "quoted" summary\n</lecture>',
    )
  })
})

describe('handing a summary over', () => {
  it('shares the text as a UTF-8 Markdown file, sent as plain text, through the sheet', async () => {
    expect(await shareText(Promise.resolve('סיכום'), 'הרצאה 3')).toBe('done')
    const [{ data, ...rest }] = native.shared
    expect(rest).toEqual({ name: 'הרצאה 3.md', type: 'text/plain', pick: true })
    expect(Buffer.from(data, 'base64').toString('utf8')).toBe('סיכום')
  })

  it('shares the PDF as one', async () => {
    expect(await sharePdf(new Blob(['%PDF']), 'L1')).toBe('done')
    expect(native.shared).toEqual([{ data: btoa('%PDF'), name: 'L1.pdf', type: 'application/pdf' }])
  })

  it('copies the text, for the site it opens when given one', async () => {
    expect(await copyText(Promise.resolve('text'))).toBe('done')
    expect(await copyText(Promise.resolve('text'), 'https://claude.ai/new')).toBe('done')
    expect(native.copied).toEqual([
      { text: 'text', url: undefined },
      { text: 'text', url: 'https://claude.ai/new' },
    ])
  })

  it('tells a text the phone lacks while offline from any other failure, handing over nothing', async () => {
    const offline = Promise.reject(new GatewayError('offline', GATEWAY_OFFLINE))
    expect(await copyText(offline)).toBe('no_text')
    expect(native.copied).toEqual([])
    native.fail = true
    expect(await copyText(Promise.resolve('text'))).toBe('failed')
  })
})
