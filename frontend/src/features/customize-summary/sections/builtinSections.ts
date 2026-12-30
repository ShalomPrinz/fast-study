import { i18n } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import type { MessageDescriptor } from '@lingui/core'

// The app's own sections by backend id: what the page calls them, and in the reader's language what their
// built-in instructions ask for. The page never shows the English prompt text itself.
const SECTIONS: Record<string, { name: MessageDescriptor; about: MessageDescriptor }> = {
  abstract: {
    name: msg({ message: 'Abstract', context: 'summary section' }),
    about: msg`One paragraph of 3 to 5 sentences that says what the lecture is about.`,
  },
  topics: {
    name: msg({ message: 'Lecture topics', context: 'summary section' }),
    about: msg`A heading for each topic, with all its ideas, examples and derivations.`,
  },
  personal: {
    name: msg({
      message: "The lecturer's personal notes and emphases",
      context: 'summary section',
    }),
    about: msg`The lecturer's opinions, warnings and points of emphasis along the lecture.`,
  },
  summary: {
    name: msg({ message: 'Summary', context: 'summary section' }),
    about: msg`One or two paragraphs with the main insights and conclusions.`,
  },
  tasks: {
    name: msg({ message: 'Required tasks', context: 'summary section' }),
    about: msg`The list of tasks that were mentioned. If none were, the section is left out.`,
  },
}

const resolve = (row: MessageDescriptor | undefined) => (row ? i18n._(row) : null)

export const builtinName = (id: string) => resolve(SECTIONS[id]?.name)

/** What a built-in section's text box shows while its wording is unedited; null for the user's own. */
export const builtinText = (id: string) => resolve(SECTIONS[id]?.about)
