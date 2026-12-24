import type {
  ConfigOptions as ConfigOptionsReply,
  GeminiModel,
  KeyVerdict,
} from '@/generated/backend'
import type { StoredSettings } from '@/generated/database'
import { SETTINGS } from '@/generated/settings'
import { createClient, failureError, isMoodleBusyError } from './http'
import { AUTO_DOWNLOADER_URL, BACKEND_URL, DATABASE_URL, runtimeBridge } from './runtime'
import { applyErrorReports } from './sentry'
import type { ErrorParams, ServiceFailure } from '@/shared/i18n/serviceErrors'

// The settings concern, spanning three services by design: a setting's owner is a property of the
// setting, not of the screen editing it — see docs/SETTINGS.md.
const backend = createClient(BACKEND_URL, 'backend service')
const database = createClient(DATABASE_URL, 'database service')
const autoDownloader = createClient(AUTO_DOWNLOADER_URL, 'auto-downloader service')

type Rules = typeof SETTINGS

// What a save sends for one setting, by its type in the shared schema.
type Value<K extends keyof Rules> = Rules[K] extends { choices: readonly (infer Choice)[] }
  ? Choice
  : {
      string: string
      secret: string
      boolean: boolean
      flag: boolean
      integer: number
      list: string[]
      choice: never
    }[Rules[K]['type']]

export type AutoRun = Value<'autoRun'>
export type AutoRemoveAfter = Value<'autoRemoveAfter'>
export type CourseStructure = Value<'courseStructure'>

// The backend applies the same fallback to an unset or unrecognised value, so both ends agree that a
// fresh install runs everything.
export function toAutoRun(stored: string | null): AutoRun {
  const { choices, default: fallback } = SETTINGS.autoRun
  return choices.find((mode) => mode === stored) ?? fallback
}

// Unset or unrecognised reads as the default, as the database reads it.
export function toCourseStructure(stored: string | null): CourseStructure {
  const { choices, default: fallback } = SETTINGS.courseStructure
  return choices.find((mode) => mode === stored) ?? fallback
}

// The store's read view. `null` is "nothing stored", which has to stay distinguishable from a
// stored value: the client, not the store, owns every default.
// A stored choice stays text: the `to…` readers above are what narrow it.
type Stored<K extends keyof Rules> = Rules[K]['type'] extends 'secret' | 'flag'
  ? boolean
  : Rules[K]['type'] extends 'choice'
    ? string | null
    : Value<K> | null
export type Settings = {
  [K in keyof Rules as Rules[K]['type'] extends 'secret' ? `${K}Set` : K]: Stored<K>
}

// A write's answer: the read view, plus whether some service missed the error-reports switch and
// takes it only after a restart. Browser dev has no switch, so it is always false there.
export interface SavedSettings extends Settings {
  errorReportsRestartNeeded: boolean
}

// The auto fallback is read only to derive the fallback list for an install that never saved one, never written.
export type SettingsField = Exclude<keyof Rules, 'geminiAutoFallback'>

// A partial save; omitted fields are left alone. The two keys are write-only — they go out here
// and never come back through `Settings`.
export type SettingsPatch = { [K in SettingsField]?: Value<K> }

function normalize(raw: StoredSettings): Settings {
  const stored: Record<string, unknown> = raw
  const view: Record<string, unknown> = {}
  for (const [key, { wire, type }] of Object.entries(SETTINGS)) {
    if (type === 'secret') view[`${key}Set`] = stored[`${wire}_set`] ?? false
    else view[key] = stored[wire] ?? null
  }
  // The browser-dev store has none of the launcher's; the switch stays null and the answers are fixed.
  // The Gemini offer reads as already answered there, so dev never shows it.
  return { ...(view as Settings), privacyConfirmed: false, heliumPrompted: true }
}

/** The `PUT /settings` body for a patch: every named field, renamed to the store's wire keys. */
export function storeBody(patch: SettingsPatch): Record<string, unknown> {
  const body: Record<string, unknown> = {}
  for (const [field, value] of Object.entries(patch)) {
    if (value !== undefined) body[SETTINGS[field as SettingsField].wire] = value
  }
  return body
}

/** The per-owner `POST /config` bodies for a patch; an owner with nothing to apply gets `null`. */
export function ownerBodies(patch: SettingsPatch): {
  backend: Record<string, unknown> | null
  database: Record<string, unknown> | null
  auto: Record<string, unknown> | null
} {
  // Each setting is owned by one running service, so its value reaches one config endpoint and never another.
  const pick = (owner: string) => {
    const owned = Object.entries(patch).filter(
      ([field]) => SETTINGS[field as SettingsField].owner === owner,
    )
    const body = storeBody(Object.fromEntries(owned))
    return Object.keys(body).length ? body : null
  }
  return { backend: pick('backend'), database: pick('database'), auto: pick('auto') }
}

/** Reads and writes the settings store. Two backings are permanent, neither is scaffolding: the
 *  Electron preload bridge in the packaged app, the database service in browser dev. */
export interface SettingsBacking {
  read(): Promise<Settings>
  write(patch: SettingsPatch): Promise<Settings & { errorReportsRestartNeeded?: boolean }>
}

const browserBacking: SettingsBacking = {
  read: async () => normalize(await database.get<StoredSettings>('/settings')),
  write: async (patch) =>
    normalize(await database.put<StoredSettings>('/settings', { json: storeBody(patch) })),
}

/** The single place the two backings are chosen between: the preload bridge exposes this exact
 *  interface, so a packaged app needs no adapter and browser dev keeps working unchanged. */
export function pickBacking(): SettingsBacking {
  return runtimeBridge()?.settings ?? browserBacking
}

export async function fetchSettings(): Promise<Settings> {
  return pickBacking().read()
}

/** Saves in two phases: the store first, since it is what a fresh boot reads back, then each
 *  changed field to its one owner's running process — so nothing ever needs a restart. */
export async function saveSettings(patch: SettingsPatch): Promise<SavedSettings> {
  const { errorReportsRestartNeeded, ...stored } = await pickBacking().write(patch)
  // The renderer's own reports follow the stored switch at once, whichever field was saved.
  applyErrorReports(stored.errorReports)
  const owners = ownerBodies(patch)
  if (owners.backend) await backend.post('/config', { json: owners.backend })
  if (owners.database) await database.post('/config', { json: owners.database })
  if (owners.auto) await autoDownloader.post('/config', { json: owners.auto })
  return { ...stored, errorReportsRestartNeeded: errorReportsRestartNeeded === true }
}

// The first-run wall's read-only check of a candidate data folder; `unknown` is anything short of a
// verdict, which never blocks — the save validates the folder again.
export type DataRootProbe =
  { kind: 'usable' } | { kind: 'unusable'; failure: ServiceFailure } | { kind: 'unknown' }

/** Asks the database whether `path` can hold the data: 200 usable, 422 with a coded reason unusable.
 *  Any other status, or a request that never got an answer, is unknown. */
export async function probeDataRoot(path: string): Promise<DataRootProbe> {
  try {
    const res = await database.send('/settings/data-root/probe', 'POST', {
      json: { data_root: path },
    })
    if (res.ok) return { kind: 'usable' }
    if (res.status !== 422) return { kind: 'unknown' }
    const err = await failureError(res)
    if (!err.code) return { kind: 'unknown' }
    return {
      kind: 'unusable',
      failure: {
        message: err.message || 'This folder cannot hold the data.',
        code: err.code,
        params: err.params ?? null,
      },
    }
  } catch {
    return { kind: 'unknown' }
  }
}

export interface Provider {
  id: string
  displayName: string
  keyPrefix: string
  consoleUrl: string
}

export interface ConfigOptions {
  providers: Provider[]
  geminiModels: GeminiModel[]
}

export type { GeminiModel }

export async function fetchConfigOptions(): Promise<ConfigOptions> {
  const raw = await backend.get<ConfigOptionsReply>('/config/options')
  const geminiModels = raw.gemini_models.map((m) => ({ id: m.id, name: m.name }))
  modelNames = new Map(geminiModels.map((m) => [m.id, m.name]))
  return {
    providers: raw.providers.map((p) => ({
      id: p.id,
      displayName: p.display_name,
      keyPrefix: p.key_prefix,
      consoleUrl: p.console_url,
    })),
    geminiModels,
  }
}

// Filled by every options fetch (InitGate runs one at boot) so error and notice text, which renders
// outside React, can show a model's name; an id the backend does not map reads as itself.
let modelNames = new Map<string, string>()

export function modelDisplayName(id: string): string {
  return modelNames.get(id) ?? id
}

export type ProbeResult = KeyVerdict['result']

/** Asks the backend to authenticate one key against its provider. Anything short of a verdict is
 *  `unverified` — an unreachable provider must never report a good key as bad. */
export async function probeKey(provider: string, key: string): Promise<ProbeResult> {
  try {
    const raw = await backend.post<KeyVerdict>('/config/probe-key', {
      json: { provider, key },
    })
    return raw.result ?? 'unverified'
  } catch {
    return 'unverified'
  }
}

// The browser prerequisite: it gates downloads and none of the pipeline, so a missing browser is a
// degraded install, never a blocked one — `missingEntries` does not count it.
export interface BrowserPrereq {
  available: boolean
  // The resolved Playwright channel and its display name; both null when the chain came up empty.
  channel: string | null
  browser: string | null
  // One English diagnostic line, present either way — on a failure it names every channel tried.
  detail: string
}

/** Answers 200 both ways: "no browser" is an answer, not a failure. Only a success is cached
 *  server-side, so re-checking after the user installs one genuinely re-probes. */
export async function fetchBrowserPrereq(): Promise<BrowserPrereq> {
  return autoDownloader.get<BrowserPrereq>('/prereqs/browser')
}

// The pre-login check of a pasted address: `supported` carries the canonical root to store,
// `unsupported` a coded reason, `unverified` anything short of a verdict (network, bot wall).
// `captcha`: the bot wall opened a challenge window on screen waiting to be solved.
export interface SiteProbe {
  status: 'supported' | 'unsupported' | 'unverified'
  site: string | null
  failure: ServiceFailure | null
  captcha: boolean
}

/** Asks the auto-downloader whether `url` is a Moodle site FastStudy can use. A failed request is
 *  `unverified`, never `unsupported` — only the site itself may say it can't work. */
export async function probeMoodleSite(url: string): Promise<SiteProbe> {
  try {
    const raw = await autoDownloader.post<{
      status?: SiteProbe['status']
      site?: string | null
      message?: string
      code?: string
      params?: ErrorParams
    }>('/site/probe', { json: { url } })
    const status = raw.status ?? 'unverified'
    return {
      status,
      site: raw.site || null,
      failure: raw.code
        ? {
            message: raw.message ?? 'This Moodle site cannot be used.',
            code: raw.code,
            params: raw.params ?? null,
          }
        : null,
      captcha: raw.params?.challengeWindow === 'captcha',
    }
  } catch (err) {
    // A busy Moodle lock is no answer about the site; the caller waits it out and asks again.
    if (isMoodleBusyError(err)) throw err
    return { status: 'unverified', site: null, failure: null, captcha: false }
  }
}
