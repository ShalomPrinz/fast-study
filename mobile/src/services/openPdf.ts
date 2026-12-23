import { Companion } from './native'

// Opens a summary PDF in another app on the phone (a PDF reader, Drive): the native side writes the
// bytes under the cache dir and opens Android's chooser on a FileProvider URI.

// `openPdf`'s rejection when no installed app opens a PDF.
export const NO_PDF_APP = 'no_app'

export type OpenOutcome = 'opened' | 'no_app' | 'failed'

// The lecture's name as a file name: what the other app shows, and keeps if it saves a copy.
export function lectureFileName(lecture: string, extension: string): string {
  const name = lecture
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')
    .trim()
    .replace(/^\.+$/, '')
  return `${name || 'summary'}.${extension}`
}

export function base64(bytes: Uint8Array): string {
  let text = ''
  // In slices, so no call gets more arguments than the engine allows.
  for (let i = 0; i < bytes.length; i += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(text)
}

// `pdf` reads the PDF first (from the phone's copy or the desktop); a failed read is a failed open.
export async function openPdfElsewhere(
  pdf: () => Promise<Blob>,
  lecture: string,
): Promise<OpenOutcome> {
  try {
    const data = base64(new Uint8Array(await (await pdf()).arrayBuffer()))
    await Companion.openPdf({ data, name: lectureFileName(lecture, 'pdf') })
    return 'opened'
  } catch (err) {
    return (err as { code?: unknown } | null)?.code === NO_PDF_APP ? 'no_app' : 'failed'
  }
}
