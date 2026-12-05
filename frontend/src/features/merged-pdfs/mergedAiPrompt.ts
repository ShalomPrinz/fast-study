import { t } from '@lingui/core/macro'

/** The Study-with-AI prompt shared by both boxes of the merge page; a function so the catalog resolves at call time. */
export function mergedAiPrompt(): string {
  return t`I want to study this material in depth, and soon I'll ask you specific questions about it. It covers several lectures and recitations from one course, in the order they were given.

To start, reply with a single sentence — "What do you want to learn first?" — followed by a numbered list of 4–6 topics from across the material to choose from.`
}
