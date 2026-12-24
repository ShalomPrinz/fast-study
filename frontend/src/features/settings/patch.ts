import { SETTINGS } from '@/generated/settings'
import {
  toAutoRun,
  toCourseStructure,
  type CourseStructure,
  type AutoRun,
  type ConfigOptions,
  type Settings,
  type SettingsPatch,
} from '@/services/settings'
import { toAiProvider, type AiProvider } from '@/shared/utils/aiChat'
import {
  effectiveFallback,
  formModel,
  sameList,
} from '@/features/settings/summary-models/geminiOrder'
import {
  autoRetryFromStore,
  autoRetryPatch,
  type AutoRetryForm,
} from '@/features/settings/auto-retry/autoRetry'
import {
  autoRemoveFromStore,
  autoRemovePatch,
  type AutoRemoveForm,
} from '@/features/settings/auto-remove/autoRemove'

export interface SettingsForm {
  geminiApiKey: string
  groqApiKey: string
  dataRoot: string
  driveEnabled: boolean
  gdriveRootFolder: string
  geminiModel: string
  // Rows 2+ of the summary models list; `null` leaves it to the stored value (the wall, or options not loaded).
  geminiFallbackModels: string[] | null
  summaryFigures: boolean
  autoRetry: AutoRetryForm
  autoRun: AutoRun
  autoRemove: AutoRemoveForm
  // `''` is "no university", which clears a stored site; `null` while a site is chosen but not yet
  // savable (in flight, unsupported), which leaves the stored one alone.
  moodleSite: string | null
  errorReports: boolean
  // Set by answering the privacy policy, either way; never unset again.
  privacyConfirmed: boolean
  aiProvider: AiProvider
  courseStructure: CourseStructure
}

/** The form as the store answers it, used on load and after every save so a later save diffs only
 *  what this page edited. */
export function formFromStore(stored: Settings, options: ConfigOptions | null): SettingsForm {
  return {
    geminiApiKey: '',
    groqApiKey: '',
    dataRoot: stored.dataRoot ?? '',
    driveEnabled: stored.driveEnabled ?? SETTINGS.driveEnabled.default,
    gdriveRootFolder: stored.gdriveRootFolder ?? '',
    geminiModel: formModel(stored, options),
    geminiFallbackModels: options ? effectiveFallback(stored, options) : null,
    summaryFigures: stored.summaryFigures ?? SETTINGS.summaryFigures.default,
    autoRetry: autoRetryFromStore(stored),
    autoRun: toAutoRun(stored.autoRun),
    autoRemove: autoRemoveFromStore(stored),
    moodleSite: stored.moodleSite ?? '',
    // Unset means off, as the launcher reads it; only the init wall starts its box checked.
    errorReports: stored.errorReports === true,
    privacyConfirmed: stored.privacyConfirmed,
    aiProvider: toAiProvider(stored.aiProvider),
    courseStructure: toCourseStructure(stored.courseStructure),
  }
}

/** The form once options arrive after it was built without them: every edit kept, and only a model the
 *  options do not list resolved as `formFromStore` would. */
export function withOptions(
  form: SettingsForm,
  stored: Settings,
  options: ConfigOptions,
): SettingsForm {
  const model = options.geminiModels.some((m) => m.id === form.geminiModel)
    ? form.geminiModel
    : formModel(stored, options)
  const fallback = form.geminiFallbackModels ?? effectiveFallback(stored, options)
  return { ...form, geminiModel: model, geminiFallbackModels: fallback }
}

/** The save patch: only the fields that actually changed. A key field is write-only and therefore
 *  renders blank, so leaving it alone must never reach the store — an empty value there clears it. */
export function buildPatch(
  form: SettingsForm,
  stored: Settings,
  canSetErrorReports: boolean,
  options: ConfigOptions | null,
): SettingsPatch {
  const patch: SettingsPatch = {}
  if (form.geminiApiKey.trim()) patch.geminiApiKey = form.geminiApiKey.trim()
  if (form.groqApiKey.trim()) patch.groqApiKey = form.groqApiKey.trim()
  if (form.dataRoot.trim() !== (stored.dataRoot ?? '')) patch.dataRoot = form.dataRoot.trim()
  // The list is written explicitly whenever either part differs from what the backend runs with, so
  // the first save ends the derived default.
  const listChanged =
    form.geminiFallbackModels !== null &&
    options !== null &&
    !sameList(form.geminiFallbackModels, effectiveFallback(stored, options))
  const modelChanged = form.geminiModel !== (stored.geminiModel ?? '')
  if (modelChanged || listChanged) {
    patch.geminiModel = form.geminiModel
    if (form.geminiFallbackModels !== null) patch.geminiFallbackModels = form.geminiFallbackModels
  }
  if (form.summaryFigures !== (stored.summaryFigures ?? SETTINGS.summaryFigures.default))
    patch.summaryFigures = form.summaryFigures
  Object.assign(patch, autoRetryPatch(form.autoRetry, stored))
  if (form.driveEnabled !== (stored.driveEnabled ?? SETTINGS.driveEnabled.default))
    patch.driveEnabled = form.driveEnabled
  // Only while Drive is on, where the field shows: the wall's untouched default is no choice to store.
  if (form.driveEnabled && form.gdriveRootFolder.trim() !== (stored.gdriveRootFolder ?? '')) {
    patch.gdriveRootFolder = form.gdriveRootFolder.trim()
  }
  if (form.autoRun !== toAutoRun(stored.autoRun)) patch.autoRun = form.autoRun
  // Nothing while the section is unchanged or half chosen; Save waits on the latter (`autoRemoveComplete`).
  Object.assign(patch, autoRemovePatch(form.autoRemove, stored, form.driveEnabled))
  if (form.moodleSite !== null && form.moodleSite !== (stored.moodleSite ?? '')) {
    patch.moodleSite = form.moodleSite
  }
  // Unset means off, as the launcher reads it, so leaving it off stores nothing. Without the launcher
  // the store has no such setting and rejects the whole save, so it is never sent.
  if (canSetErrorReports && form.errorReports !== (stored.errorReports === true)) {
    patch.errorReports = form.errorReports
  }
  if (form.privacyConfirmed && !stored.privacyConfirmed) patch.privacyConfirmed = true
  if (form.aiProvider !== toAiProvider(stored.aiProvider)) patch.aiProvider = form.aiProvider
  if (form.courseStructure !== toCourseStructure(stored.courseStructure)) {
    patch.courseStructure = form.courseStructure
  }
  return patch
}

/** The init wall's save: the changed fields, `errorReports` stored explicitly, and `heliumPrompted`
 *  so a new install never gets the Gemini model offer. Both launcher-only fields wait on the launcher. */
export function wallPatch(
  form: SettingsForm,
  stored: Settings,
  canSetErrorReports: boolean,
  options: ConfigOptions | null,
): SettingsPatch {
  const patch = buildPatch(form, stored, canSetErrorReports, options)
  if (canSetErrorReports) {
    patch.errorReports = form.errorReports
    patch.heliumPrompted = true
  }
  return patch
}

/** The form once a site was saved on its own: every other edit kept, the site taken from the store,
 *  so the next Save does not send it again. */
export function withSavedSite(form: SettingsForm, saved: Settings): SettingsForm {
  return { ...form, moodleSite: saved.moodleSite ?? '' }
}

/** The form once the auto-remove section was applied on its own: every other edit kept. */
export function withSavedAutoRemove(form: SettingsForm, saved: Settings): SettingsForm {
  return { ...form, autoRemove: autoRemoveFromStore(saved) }
}
