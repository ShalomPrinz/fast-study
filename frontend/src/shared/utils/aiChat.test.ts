import { describe, expect, it } from 'vitest'
import {
  AI_PROVIDERS,
  assignmentClipboardText,
  clipboardText,
  mergedClipboardText,
  hasAssignmentGuides,
  toAiProvider,
} from './aiChat'

describe('clipboardText', () => {
  it('puts the prompt, a blank line, then the summary inside a lecture tag', () => {
    expect(clipboardText('Study this.', 'Physics', 'Lecture 1', '# Summary\nbody')).toBe(
      'Study this.\n\n<lecture course="Physics" title="Lecture 1">\n# Summary\nbody\n</lecture>',
    )
  })

  it("replaces double quotes in the course and lecture names with ' so the tag stays well-formed", () => {
    expect(clipboardText('P', 'תשפ"ה', 'say "hi"', 'a "quoted" summary')).toBe(
      'P\n\n<lecture course="תשפ\'ה" title="say \'hi\'">\na "quoted" summary\n</lecture>',
    )
  })
})

describe('mergedClipboardText', () => {
  it('wraps the content in a merged tag, quotes in names become apostrophes', () => {
    expect(mergedClipboardText('P', 'תשפ"ה', 'say "hi"', '# A\nbody')).toBe(
      'P\n\n<merged course="תשפ\'ה" title="say \'hi\'">\n# A\nbody\n</merged>',
    )
  })
})

describe('toAiProvider', () => {
  it('keeps a known provider', () => {
    expect(toAiProvider('chatgpt')).toBe('chatgpt')
    expect(toAiProvider('gemini')).toBe('gemini')
    expect(toAiProvider('claude')).toBe('claude')
  })

  it('falls back to claude when nothing or something unknown is stored', () => {
    expect(toAiProvider(null)).toBe('claude')
    expect(toAiProvider(undefined)).toBe('claude')
    expect(toAiProvider('copilot')).toBe('claude')
    expect(toAiProvider('')).toBe('claude')
  })
})

describe('AI_PROVIDERS', () => {
  it('opens each provider at its fresh-chat URL', () => {
    expect(AI_PROVIDERS.claude.url).toBe('https://claude.ai/new')
    expect(AI_PROVIDERS.chatgpt.url).toBe('https://chatgpt.com/')
    expect(AI_PROVIDERS.gemini.url).toBe('https://gemini.google.com/app')
  })
})

describe('assignmentClipboardText', () => {
  const base = {
    prompt: 'P',
    course: 'C',
    assignment: 'HW "1"',
    files: [],
    lectures: [],
    intuition: null,
    solution: null,
  }

  it('wraps each summary, then the guides that exist, in an assignment tag', () => {
    expect(
      assignmentClipboardText({
        ...base,
        lectures: [{ kind: 'recitation', title: 'R 4', summary: 'sum' }],
        intuition: 'hints',
        solution: 'answers',
      }),
    ).toBe(
      'P\n\n<assignment course="C" title="HW \'1\'">\n<lecture kind="recitation" title="R 4">\nsum\n</lecture>\n<intuition_guide>\nhints\n</intuition_guide>\n<solution>\nanswers\n</solution>\n</assignment>',
    )
  })

  it('puts each file transcription first, inside the assignment tag', () => {
    expect(
      assignmentClipboardText({
        ...base,
        files: [{ name: 'hw "1".pdf', text: 'Q1' }],
        lectures: [{ kind: 'lecture', title: 'L', summary: 's' }],
      }),
    ).toBe(
      'P\n\n<assignment course="C" title="HW \'1\'">\n<assignment_file name="hw \'1\'.pdf">\nQ1\n</assignment_file>\n<lecture kind="lecture" title="L">\ns\n</lecture>\n</assignment>',
    )
  })

  it('leaves out a guide that does not exist', () => {
    const out = assignmentClipboardText({ ...base, solution: 'answers' })
    expect(out).not.toContain('<intuition_guide>')
    expect(out).toContain('<solution>')
  })
})

describe('hasAssignmentGuides', () => {
  it('is false with neither guide', () => {
    expect(hasAssignmentGuides({ intuition: null, solution: null })).toBe(false)
  })

  it('is true with either guide', () => {
    expect(hasAssignmentGuides({ intuition: 'x', solution: null })).toBe(true)
    expect(hasAssignmentGuides({ intuition: null, solution: 'x' })).toBe(true)
  })
})
