# SETTINGS — the settings store

The one thing this service writes **outside `DATA_ROOT`**: the repo-root `.env`, backing the app's
settings surface in browser dev. `settings.py` resolves it from the module's own location, never
from the cwd — each service runs with its own directory as cwd.

Under Electron the same fields live in `%APPDATA%` (the API keys in a `safeStorage` blob beside
it), so the two backings must agree on shape. The field names below are the wire contract: they
match `backend/services/settings.py` and the frontend's `WIRE` map in
`frontend/src/services/settings.ts`, and the Electron store holds to the same names.

## Fields

`GET /settings` answers with every field, `null` for any key absent from `.env` — the client
applies its own defaults, and an absent value has to stay distinguishable from a stored one.

| Field                                             | `.env` key                                        |
| ------------------------------------------------- | ------------------------------------------------- |
| `data_root`                                        | `DATA_ROOT`                                       |
| `gemini_api_key_set` / `groq_api_key_set` (bool)   | `GEMINI_API_KEY` / `GROQ_API_KEY`                 |
| `gemini_model`                                     | `GEMINI_MODEL`                                    |
| `gemini_auto_fallback` (bool)                      | `GEMINI_AUTO_FALLBACK`                            |
| `gemini_fallback_models` (list of model ids)       | `GEMINI_FALLBACK_MODELS`                          |
| `auto_retry` (bool), `auto_retry_count`, `auto_retry_minutes` (ints) | `AUTO_RETRY`, `AUTO_RETRY_COUNT`, `AUTO_RETRY_MINUTES` |
| `drive_enabled`, `gdrive_root_folder`              | `DRIVE_ENABLED`, `GDRIVE_ROOT_FOLDER`             |
| `auto_run`                                         | `AUTO_RUN`                                        |
| `summary_figures` (bool; the backend defaults it off) | `SUMMARY_FIGURES`                              |
| `moodle_site` (the auto-downloader's)              | `MOODLE_SITE`                                     |
| `ai_provider` (the "Study with AI" pick)           | `AI_PROVIDER`                                     |
| `auto_remove`, `auto_remove_after`                 | `AUTO_REMOVE`, `AUTO_REMOVE_AFTER`                |
| `course_structure`                                 | `COURSE_STRUCTURE`                                |

Fields come in three kinds — `STRING_FIELDS`, `BOOL_FIELDS`, `INT_FIELDS` (the two `auto_retry_*` counts) — which is
all the store knows about a value. It validates the _type_ and nothing else: an integer is stored as
any integer, and clamping it to a meaningful range is the owning service's job. The backend owns the `auto_retry*` defaults (on, 3, 10) and ranges; the store holds no default and reads `null` when unset. `gemini_fallback_models` is the one list: JSON array on the wire, `,`-joined in the env, `[]` stored as the literal `none` (a blank would read as unset), absent reads `null`; ids must be non-empty strings without `,` or quotes (else `setting_must_be_string_list`), never checked against a catalog. Meaning belongs to the owning service;
the store stays generic. The one exception is `auto_run`, stored lowercased and refused
(`setting_invalid_choice`) unless `off`/`audio`/`full`, because the backend silently runs an unknown
mode as `full`; the list is a deliberate copy of the backend's `AUTO_RUN_MODES`. `ai_provider` follows
the same rule against `claude`/`chatgpt`/`gemini`, mirroring `electron/store.js`, and reads back `null`
when the stored value is not one of them; no service reads it, only the renderer. `auto_remove`
(`off`/`video`/`audio`, cumulative: `audio` removes the video too) and `auto_remove_after`
(`pdf`/`drive`) follow the same rule, mirroring `electron/store.js`; the backend owns their defaults. `course_structure`
(`split`/`lectures_all`/`lectures_some`; the client defaults `null` to `split`) follows it too, and is this
service's own: see [The course-structure mode](#the-course-structure-mode). An int that is unparsable in
`.env` reads back as `null`, the same as an absent one, so a hand-edited typo falls back to the
client's default instead of erroring. `PUT` rejects a boolean for an int field, which Python would
otherwise store as `1`.

The two API keys are **write-only**: `PUT` accepts `gemini_api_key` / `groq_api_key`, and the read
path reports only whether each is set, so a stored key never travels back to the client — the same
rule `safeStorage` follows under Electron.

The list is closed to **credentials, `DATA_ROOT`, the backend's own pipeline config, and the
auto-downloader's Moodle site, and the AI provider the Electron store also holds** — nothing else. A purely visual preference (the UI language, the sidebar's lectures/courses mode) is the browser
profile's, kept in its `localStorage`, and `PUT` rejects it as an unknown setting: routing it through
a file every service reads would make one machine's cosmetics everyone's configuration.

## Merge, never rewrite

`PUT /settings` takes a partial object of the same fields. **Only the named keys are touched**, so
ports, `FRONTEND_URL`, comments, blank lines, ordering and every unknown
key survive. New keys append at the end. An omitted field — and a `null`, so echoing a read back
blanks nothing — is left alone; `""` clears.

Values are written single-quoted with every `\` doubled and every `'` escaped as `\'`, because
python-dotenv unescapes `\\` and `\'` inside single quotes — so `\\nas\share` and `Rotem's notes` read
back intact. npm `dotenv` does not, so a key a Node service also reads (`NODE_READ_FIELDS`: `moodle_site`,
the two API keys) refuses any `'`, and `moodle_site` any `\` too. `data_root` is not one: Node reads it only in
the Sentry scrubber, which already misreads a Windows path's doubled backslashes, so `Rotem's data` stays valid. A value containing a line
break is refused for every key (`setting_may_not_contain_quotes`, a name kept for the catalogs). Trailing `\` are stripped (`C:\data\` → `C:\data`, `\\srv\share\` → `\\srv\share`), because
python-dotenv reads a closing `\\'` as an escaped quote whenever a later line holds a `'`, losing that
value and the next. A bare drive root keeps one (`C:\\` → `C:\`) since `C:` means the current
directory on drive C, and is written unquoted, which python-dotenv reads literally.

A value an older build wrote undoubled reads back unchanged unless it held `\\`, which reads as one
`\` and must be re-entered.

## `DATA_ROOT` validation

Validated before it is stored, by `PUT /settings` and `POST /config` alike: it must be absolute (a
relative root would resolve against each service's own cwd), it is created if missing, and a probe
file is written and deleted to prove the location is writable — otherwise an unwritable root
surfaces as a pipeline failure minutes later. A root the OS will not even stat (a parent denies
traversal) is `data_root_not_writable` too.

`POST /settings/data-root/probe` runs the same shape checks for the first-run wall but creates and
writes nothing: a missing root passes when its nearest existing ancestor is a writable directory.
Writability there is `os.access`, which reads permission bits only (on Windows just the read-only
flag), so the probe is advisory and the save's real write stays authoritative. Approval is `200` `{path}`; a
rejection is a `422` coded failure carrying the same four codes.

## Where the root lives, and the unconfigured state

`fs/paths.py` holds the root as module state (`_data_root`), written only by `set_data_root()`.
`database_main.py` seeds it from the loaded `.env` when `DATA_ROOT` is present and non-empty, and
`POST /config` sets it again through the same writer — so a settings change needs no restart.

An absent or blank `DATA_ROOT` leaves the root **unset** and the service still boots: that is the
fresh-install state the first-run wall exists for. `GET /settings`, `PUT /settings` and
`POST /config` read and write `.env` directly, so they answer normally while unset — `data_root` is
simply `null`. Every filesystem endpoint instead answers `409` `{error}`, because `data_root()`
raises `DataRootNotConfigured` rather than falling back to a relative path that would write courses
into the service's own cwd.

Changing the root **re-points only and never moves data**, so a change mid-run splits a lecture
across two roots. That is a different condition from the unset root above, and its guard is
advisory: it lives in the frontend, which knows what is in flight, and no status code is returned
for it here.

## The course-structure mode

The live mode is module state in `fs/tree.py`, written only by `set_course_structure()`: seeded at
import from the `COURSE_STRUCTURE` env var (the loaded `.env` in dev, the launcher's store env under
Electron; absent or invalid is `split`) and set again by `POST /config {course_structure}`, which
broadcasts a `notify` so every open tree re-reads its flags. Like `DATA_ROOT`, `PUT /settings` only
rewrites `.env`; the client applies the change live through `POST /config` after either store write.
`GET /course_structure` reads the live mode back — the only source under Electron, where `.env` is empty.

`read_tree` resolves it per course into `lectures_only`: true under `lectures_all`, true under
`lectures_some` only for a course holding `.lectures_only`, false under `split`. Markers are never
touched by a mode change, so switching back to `lectures_some` restores the earlier picks.
