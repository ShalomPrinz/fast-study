// Every user setting's rules, once. `npm run types` writes them out for each service that holds settings, so
// change a rule here and run it. A field's env var is its upper-case name, its key in the window the camelCase one.
//
// `type`: `secret` is write-only and reads back as set or unset; `flag` is a boolean that reads false when unset,
// where every other type reads null; `list` is a list of non-empty strings.
// `owner`: the one running service a save is pushed to. `window` is only stored, by both stores; `launcher` is
// known to the launcher's store alone, so browser dev has none of those.
// `default`: what an unset value means. A field with none has no such value.
export const SETTINGS = {
  data_root: { type: 'string', owner: 'database' },
  gemini_api_key: { type: 'secret', owner: 'backend' },
  groq_api_key: { type: 'secret', owner: 'backend' },
  // The model ids are the backend's own list (GEMINI_MODEL_NAMES), so no other service checks one.
  gemini_model: { type: 'string', owner: 'backend' },
  // The fallback order after gemini_model; [] is no fallback, unset is derived (docs/MIGRATIONS.md).
  gemini_fallback_models: { type: 'list', owner: 'backend' },
  // Temporary, only seeds the derived list above: docs/MIGRATIONS.md, "Derived summary model fallback list".
  gemini_auto_fallback: { type: 'boolean', owner: 'backend', default: true },
  summary_figures: { type: 'boolean', owner: 'backend', default: false },
  auto_retry: { type: 'boolean', owner: 'backend', default: true },
  auto_retry_count: { type: 'integer', owner: 'backend', default: 3, min: 1, max: 10 },
  auto_retry_minutes: { type: 'integer', owner: 'backend', default: 10, min: 1, max: 120 },
  drive_enabled: { type: 'boolean', owner: 'backend', default: false },
  gdrive_root_folder: { type: 'string', owner: 'backend' },
  // How much of the pipeline an automatic trigger may run: a ceiling, never a cap on the user's own run.
  auto_run: {
    type: 'choice',
    owner: 'backend',
    choices: ['off', 'audio', 'full'],
    default: 'full',
  },
  // Cumulative: `audio` removes the video too.
  auto_remove: {
    type: 'choice',
    owner: 'backend',
    choices: ['off', 'video', 'audio'],
    default: 'off',
  },
  // The output whose existence makes the files removable; unset removes nothing.
  auto_remove_after: { type: 'choice', owner: 'backend', choices: ['pdf', 'drive'] },
  // The university's Moodle root, always the canonical one the site probe answered.
  moodle_site: { type: 'string', owner: 'auto' },
  // Recitations apart, among the lectures of every course, or only in the courses picked.
  course_structure: {
    type: 'choice',
    owner: 'database',
    choices: ['split', 'lectures_all', 'lectures_some'],
    default: 'split',
  },
  // The "Study with AI" chat.
  ai_provider: {
    type: 'choice',
    owner: 'window',
    choices: ['claude', 'chatgpt', 'gemini'],
    default: 'claude',
  },
  // The launcher turns it into each process's Sentry flag itself; unset sends nothing.
  error_reports: { type: 'boolean', owner: 'launcher' },
  // Whether the user answered the privacy notice, either way.
  privacy_confirmed: { type: 'flag', owner: 'launcher' },
  // Temporary: docs/MIGRATIONS.md, "Gemini Helium prompt".
  helium_prompted: { type: 'flag', owner: 'launcher' },
};
