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
// `no_app`: the app it goes straight to is gone, or nothing opens the site.
export type HandOver = 'done' | 'no_text' | 'no_app' | 'failed'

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
    if (err instanceof GatewayError && err.code === GATEWAY_OFFLINE) return 'no_text'
    return (err as { code?: unknown } | null)?.code === 'no_app' ? 'no_app' : 'failed'
  }
}

export const sharePdf = (pdf: Blob, lecture: string) =>
  settle(
    pdf.arrayBuffer().then((buffer) =>
      Companion.shareFile({
        data: base64(new Uint8Array(buffer)),
        name: lectureFileName(lecture, 'pdf'),
        type: 'application/pdf',
      }),
    ),
  )

// The text as a file, since Android caps the text an app can be sent directly. It is a `.md` shared as plain
// text, the type more apps accept. To `app`, or through the share sheet, which then reports its pick.
export const shareText = (text: Promise<string>, lecture: string, app?: string) =>
  settle(
    text.then((value) =>
      Companion.shareFile({
        data: base64(new TextEncoder().encode(value)),
        name: lectureFileName(lecture, 'md'),
        type: 'text/plain',
        ...(app ? { app } : { pick: true }),
      }),
    ),
  )

// Copies the text, then opens `url` to paste it into when there is one.
export const copyText = (text: Promise<string>, url?: string) =>
  settle(text.then((value) => Companion.copyText({ text: value, url })))
