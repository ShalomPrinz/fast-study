import { AI_SITES, copyText, shareText, type HandOver } from './handOver'
import { Companion, type SharePicked } from './native'

// The last way the user studied a summary with AI, which the summary page then offers in one tap.

export type StudyChoice =
  // An AI's own app, or any other app the file went to; `app` is its component.
  | { kind: 'ai_app' | 'app'; app: string; name: string }
  // An AI's site, by its AI_SITES name.
  | { kind: 'site'; name: string }
  // Copied to paste anywhere.
  | { kind: 'copy' }

// Packages whose app is an AI chat, so "Study with …" is true of it.
const AI_PACKAGES = ['com.anthropic.claude', 'com.openai.chatgpt', 'com.google.android.apps.bard']

export function choiceOf(picked: SharePicked): StudyChoice {
  if ('copied' in picked) return { kind: 'copy' }
  const { app, name, target } = picked
  if (AI_PACKAGES.includes(app.split('/')[0])) return { kind: 'ai_app', app, name }
  return { kind: 'app', app, name: target ? `${name} (${target})` : name }
}

const KEY = 'studyChoice'

export function savedChoice(): StudyChoice | null {
  try {
    const choice = JSON.parse(localStorage.getItem(KEY) ?? 'null') as StudyChoice | null
    // A site this version no longer offers counts as none.
    return choice?.kind === 'site' && !siteUrl(choice.name) ? null : choice
  } catch {
    return null
  }
}

// Null forgets it.
export function saveChoice(choice: StudyChoice | null): void {
  try {
    if (choice) localStorage.setItem(KEY, JSON.stringify(choice))
    else localStorage.removeItem(KEY)
  } catch {
    // A closed store only costs the one-tap button.
  }
}

// Saves what is picked in the share sheets `shareText` opens; one closed without a pick saves nothing.
export function savePicks(): () => void {
  const handle = Companion.addListener('sharePicked', (picked) =>
    saveChoice(choiceOf(picked)),
  ).catch(() => null)
  return () => void handle.then((h) => h?.remove())
}

const siteUrl = (name: string) => AI_SITES.find((site) => site.name === name)?.url

// Goes straight to the choice; an app that is gone is forgotten, as `no_app`.
export async function repeatChoice(
  choice: StudyChoice,
  text: Promise<string>,
  lecture: string,
): Promise<HandOver> {
  if (choice.kind === 'copy') return copyText(text)
  if (choice.kind === 'site') return copyText(text, siteUrl(choice.name))
  const outcome = await shareText(text, lecture, choice.app)
  if (outcome === 'no_app') saveChoice(null)
  return outcome
}
