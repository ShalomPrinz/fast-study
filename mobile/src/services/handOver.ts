import { GATEWAY_OFFLINE, GatewayError } from './gateway'
import type { LibraryLecture } from './library'
import { Companion } from './native'
import { base64, lectureFileName } from './openPdf'

// Hands a summary out of the app: its PDF or text through Android's share sheet, or its text copied,
// for an AI's site or to paste anywhere.

// Each AI's fresh-chat page, where the user pastes. Names are brands, the same in every language.
export const AI_SITES = [
  { name: 'Claude', url: 'https://claude.ai/new' },
  { name: 'ChatGPT', url: 'https://chatgpt.com/' },
  { name: 'Gemini', url: 'https://gemini.google.com/app' },
] as const

// `no_text`: the desktop is offline and the phone never saved this summary's text.
export type HandOver = 'done' | 'no_text' | 'failed'

// A `"` in a name would close the attribute early, so it becomes `'`.
const attr = (value: string) => value.replace(/"/g, "'")

// The prompt, a blank line, then the summary in a `<lecture>` tag, as the desktop's Study with AI copies it.
export function studyText(
  prompt: string,
  lecture: Pick<LibraryLecture, 'course' | 'name'>,
  summary: string,
): string {
  return `${prompt}\n\n<lecture course="${attr(lecture.course)}" title="${attr(lecture.name)}">\n${summary}\n</lecture>`
}

async function settle(sent: Promise<void>): Promise<HandOver> {
  try {
    await sent
    return 'done'
  } catch (err) {
    return err instanceof GatewayError && err.code === GATEWAY_OFFLINE ? 'no_text' : 'failed'
  }
}

async function shareFile(bytes: Uint8Array, name: string, type: string) {
  await Companion.shareFile({ data: base64(bytes), name, type })
}

export const sharePdf = (pdf: Blob, lecture: string) =>
  settle(
    pdf
      .arrayBuffer()
      .then((buffer) =>
        shareFile(new Uint8Array(buffer), lectureFileName(lecture, 'pdf'), 'application/pdf'),
      ),
  )

// A file, since Android caps the text an app can be sent directly; `.txt`, since AI apps take plain text
// files while not all list Markdown.
export const shareText = (text: Promise<string>, lecture: string) =>
  settle(
    text.then((value) =>
      shareFile(new TextEncoder().encode(value), lectureFileName(lecture, 'txt'), 'text/plain'),
    ),
  )

// Copies the text, then opens `url` to paste it into when there is one.
export const copyText = (text: Promise<string>, url?: string) =>
  settle(text.then((value) => Companion.copyText({ text: value, url })))
