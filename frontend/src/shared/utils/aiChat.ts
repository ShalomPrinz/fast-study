// The "Study with AI" card's pure half: which chats it can open, and what it puts on the clipboard.
import { SETTINGS } from '@/generated/settings'

export const AI_PROVIDER_IDS = SETTINGS.aiProvider.choices
export type AiProvider = (typeof AI_PROVIDER_IDS)[number]

// Names are brands, the same in every language, so they are not catalog entries. Each URL is the
// provider's fresh-chat page: nothing is prefilled, the user pastes.
export const AI_PROVIDERS: Record<AiProvider, { name: string; url: string }> = {
  claude: { name: 'Claude', url: 'https://claude.ai/new' },
  chatgpt: { name: 'ChatGPT', url: 'https://chatgpt.com/' },
  gemini: { name: 'Gemini', url: 'https://gemini.google.com/app' },
}

/** Unset or unknown means the default. */
export function toAiProvider(stored: string | null | undefined): AiProvider {
  return AI_PROVIDER_IDS.find((id) => id === stored) ?? SETTINGS.aiProvider.default
}

// A `"` in a name would close the attribute early, so it becomes `'`.
const attr = (value: string) => value.replace(/"/g, "'")

/** The prompt, a blank line, then the summary wrapped in a `<lecture>` tag naming its course and title. */
export function clipboardText(
  prompt: string,
  course: string,
  lecture: string,
  summary: string,
): string {
  return `${prompt}\n\n<lecture course="${attr(course)}" title="${attr(lecture)}">\n${summary}\n</lecture>`
}

/** The prompt, a blank line, then the merged summaries wrapped in a `<merged>` tag naming the course and title. */
export function mergedClipboardText(
  prompt: string,
  course: string,
  title: string,
  content: string,
): string {
  return `${prompt}\n\n<merged course="${attr(course)}" title="${attr(title)}">\n${content}\n</merged>`
}

/** Whether any guide exists; without one the AI has no way to know the assignment's questions. */
export function hasAssignmentGuides(docs: { intuition: unknown; solution: unknown }): boolean {
  return docs.intuition !== null || docs.solution !== null
}

export interface AssignmentClipboardInput {
  prompt: string
  course: string
  assignment: string
  files: { name: string; text: string }[]
  lectures: { kind: string; title: string; summary: string }[]
  intuition: string | null
  solution: string | null
}

/** The prompt, a blank line, then an `<assignment>` tag holding each file's transcription, each chosen summary and the guides that exist. */
export function assignmentClipboardText(input: AssignmentClipboardInput): string {
  const parts = input.files.map(
    (f) => `<assignment_file name="${attr(f.name)}">\n${f.text}\n</assignment_file>`,
  )
  parts.push(
    ...input.lectures.map(
      (l) => `<lecture kind="${attr(l.kind)}" title="${attr(l.title)}">\n${l.summary}\n</lecture>`,
    ),
  )
  if (input.intuition !== null)
    parts.push(`<intuition_guide>\n${input.intuition}\n</intuition_guide>`)
  if (input.solution !== null) parts.push(`<solution>\n${input.solution}\n</solution>`)
  return `${input.prompt}\n\n<assignment course="${attr(input.course)}" title="${attr(input.assignment)}">\n${parts.join('\n')}\n</assignment>`
}
