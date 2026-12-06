import { describe, expect, it } from 'vitest'
import type { AssignmentFile, RunError, RunnerStatus } from '@/types'
import { attachedFileTexts, fileRun, fileTextState, needsConversion } from './assignmentFileText'

const file = (name: string, text_mtime: number | null = null, attach = true): AssignmentFile => ({
  name,
  size: 1,
  mtime: 1,
  attach,
  text_mtime,
})
const err = (retry = false): RunError => ({
  step: 'transcribe',
  message: 'm',
  code: 'file_text_failed',
  params: {},
  provider: null,
  blocked: false,
  retry: retry ? { attempt: 1, of: 3, at: '2026-01-01T00:00:00Z' } : null,
})
const status = (running: string[], errors: Record<string, RunError> = {}) =>
  ({
    inFlight: running.map((f) => ({
      course: 'C',
      lecture: 'A',
      kind: 'assignment_file',
      step: 'transcribe',
      startedAt: '',
      file: f,
    })),
    errors,
  }) as unknown as RunnerStatus
const KEY = (f: string) => `C||A||assignment_file||${f}`
const supported = new Set(['pdf'])

describe('fileTextState', () => {
  it('reads running, retrying, failed, ready and none in that order', () => {
    expect(
      fileTextState(
        status(['a.pdf'], { [KEY('a.pdf')]: err() }),
        'C',
        'A',
        file('a.pdf'),
        supported,
      ),
    ).toBe('transcribing')
    expect(
      fileTextState(status([], { [KEY('a.pdf')]: err(true) }), 'C', 'A', file('a.pdf'), supported),
    ).toBe('retrying')
    expect(
      fileTextState(status([], { [KEY('a.pdf')]: err() }), 'C', 'A', file('a.pdf'), supported),
    ).toBe('failed')
    expect(fileTextState(status([]), 'C', 'A', file('a.pdf', 5), supported)).toBe('ready')
    expect(fileTextState(status([]), 'C', 'A', file('a.pdf'), supported)).toBeNull()
  })

  it('shows nothing for a switched-off or unsupported file, whatever its text or error', () => {
    const errors = { [KEY('a.pdf')]: err(), [KEY('d.zip')]: err() }
    expect(
      fileTextState(status(['a.pdf'], errors), 'C', 'A', file('a.pdf', 5, false), supported),
    ).toBeNull()
    expect(fileTextState(status([], errors), 'C', 'A', file('d.zip', 5), supported)).toBeNull()
  })

  it('ignores another file of the assignment', () => {
    expect(fileTextState(status(['b.pdf']), 'C', 'A', file('a.pdf'), supported)).toBeNull()
  })
})

describe('attachedFileTexts', () => {
  it('splits switched-on supported files by text and flags pending ones', () => {
    const files = [
      file('a.pdf', 5),
      file('b.pdf'),
      file('c.pdf', 5, false),
      file('d.zip', 5),
      file('e.pdf'),
    ]
    const out = attachedFileTexts(status(['e.pdf']), 'C', 'A', files, supported)
    expect(out).toEqual({ withText: ['a.pdf'], withoutText: ['b.pdf'], pending: true })
  })

  it('does not wait on a file whose failure has an auto retry pending', () => {
    const st = status([], { [KEY('a.pdf')]: err(true) })
    const out = attachedFileTexts(st, 'C', 'A', [file('a.pdf')], supported)
    expect(out).toEqual({ withText: [], withoutText: ['a.pdf'], pending: false })
  })

  it('is not pending once nothing runs', () => {
    expect(attachedFileTexts(status([]), 'C', 'A', [file('a.pdf')], supported).pending).toBe(false)
  })
})

describe('fileRun', () => {
  it('finds the running entry of the file only', () => {
    expect(fileRun(status(['a.pdf']), 'C', 'A', 'a.pdf')?.file).toBe('a.pdf')
    expect(fileRun(status(['b.pdf']), 'C', 'A', 'a.pdf')).toBeUndefined()
    expect(fileRun(null, 'C', 'A', 'a.pdf')).toBeUndefined()
  })
})

describe('needsConversion', () => {
  const all = new Set(['pdf', 'txt', 'docx', 'png'])
  it('lists attached code-converted files with no text and no failure', () => {
    const files = [
      file('a.txt'),
      file('b.docx', 5),
      file('c.pdf'),
      file('d.png'),
      file('e.txt', null, false),
      file('f.txt'),
    ]
    const st = status([], { [KEY('f.txt')]: err() })
    expect(needsConversion(st, 'C', 'A', files, all)).toEqual(['a.txt'])
  })
})

describe('non-PDF rows', () => {
  const all = new Set(['pdf', 'txt'])
  it('show ready or failed, never a run state', () => {
    expect(fileTextState(status([]), 'C', 'A', file('a.txt', 5), all)).toBe('ready')
    expect(fileTextState(status([], { [KEY('a.txt')]: err() }), 'C', 'A', file('a.txt'), all)).toBe(
      'failed',
    )
    expect(fileTextState(status([]), 'C', 'A', file('a.txt'), all)).toBeNull()
  })
})
