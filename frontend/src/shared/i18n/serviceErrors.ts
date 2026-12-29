import { msg } from '@lingui/core/macro'
import { i18n } from '@lingui/core'
import type { MessageDescriptor } from '@lingui/core'
import { modelDisplayName } from '@/services/settings'
import type { ErrorParams, ServiceFailure } from '@/types'

// Defined in `@/types` so `mobile/` can import them without Lingui; re-exported for existing importers.
export type { ErrorParams, ServiceFailure } from '@/types'

// What a failure reads as: one translated sentence, and third-party text to print verbatim under
// it. `detail` is never translated and is rendered direction-isolated (`ServiceError`).
export interface ResolvedFailure {
  headline: string
  detail: string | null
  // A translated second sentence under the headline, for a param that only some failures carry.
  hint: string | null
}

// Every code with a sentence of its own, keyed exactly as the services spell it. A code absent
// here renders the generic headline over the service's English prose instead — the `dev` and `uncertain` rows of
// docs/ERROR-CODES.md are deliberately absent, and so is anything a service adds before its row.
// The messages are written as raw ICU so the params bind at resolve time, not at module load.
const MESSAGES: Record<string, MessageDescriptor> = {
  // Shared across services
  // `download` and `prepare` need a file no pipeline step produces: the video comes from a download, the audio from an upload.
  missing_prerequisite: msg({
    message:
      '{step, select, download {This step needs {file}, which is not there yet. Download the lecture video first.} prepare {This step needs {file}, which is not there yet. Add the lecture audio file first.} other {This step needs {file}, which is not there yet. Run the step before it first.}}',
  }),
  course_not_found: msg({ message: 'The course "{course}" was not found.' }),
  lecture_not_found: msg({
    message: '"{lecture}" no longer exists in "{course}". It may have been renamed or deleted.',
  }),
  file_not_found: msg({ message: '{file} was not found.' }),
  internal_error: msg({ message: 'Something went wrong.' }),
  storage_unavailable: msg({
    message: "Part of FastStudy isn't responding. Restart the app.",
  }),
  storage_error: msg({ message: "FastStudy couldn't reach your files. Try again." }),

  // backend — HTTP
  step_disabled: msg({ message: 'That step is turned off in settings.' }),
  google_credentials_missing: msg({
    message: "Google Drive can't be connected: a file FastStudy needs is missing from {path}.",
  }),

  // backend — pipeline
  empty_file: msg({ message: '{file} came out empty. Run the step that creates it again.' }),
  materials_empty: msg({
    message:
      'Every attached material is empty, so there is nothing to summarize. Replace them and try again.',
  }),
  material_too_large: msg({
    message:
      'These materials are over {limit_mb} MB: {files}. Turn them off for the summary, then try again.',
  }),
  audio_extraction_failed: msg({ message: 'Could not extract the audio from the video.' }),
  transcription_failed: msg({ message: 'Transcribing the audio failed.' }),
  unreadable_audio: msg({ message: 'Could not read the audio in {file}.' }),
  missing_api_key: msg({
    message:
      '{provider, select, gemini {The Gemini API key is not set. Add it in Settings.} groq {The Groq API key is not set. Add it in Settings.} other {The {provider} API key is not set. Add it in Settings.}}',
  }),
  api_key_rejected: msg({
    message:
      '{provider, select, gemini {The Gemini API key was rejected. Check it in Settings.} groq {The Groq API key was rejected. Check it in Settings.} other {The {provider} API key was rejected. Check it in Settings.}}',
  }),
  gemini_quota_exhausted: msg({
    message:
      "{scope, select, daily {Gemini's daily quota is used up. It resets at midnight Pacific time.} other {Gemini's rate limit was reached. Try again in a minute.}}",
  }),
  gemini_quota_blocked: msg({
    message: "Gemini's daily quota is used up. It resets at midnight Pacific time.",
  }),
  groq_rate_limited: msg({
    message: "Groq's rate limit was reached. Try again in a few minutes.",
  }),
  groq_rate_limit_blocked: msg({
    message: "Groq's rate limit was reached, so this step was not attempted.",
  }),
  gemini_overloaded: msg({
    message:
      '{model, select, undefined {The Gemini model is under high demand right now. This is usually temporary, so try again later.} other {The model {model} is under high demand right now. This is usually temporary, so try again later.}}',
  }),
  gemini_timeout: msg({
    message:
      '{model, select, undefined {The Gemini model did not respond for {seconds} seconds, so the request was stopped. Try again.} other {The model {model} did not respond for {seconds} seconds, so the request was stopped. Try again.}}',
  }),
  // The transport's own text rides in `detail`.
  gemini_unreachable: msg({
    message:
      '{model, select, undefined {Could not reach Gemini. Check your internet connection and try again.} other {Could not reach the model {model}. Check your internet connection and try again.}}',
  }),
  // The Groq SDK's own text rides in `detail`.
  groq_unreachable: msg({
    message:
      'Could not reach Groq to transcribe the audio. Check your internet connection and try again.',
  }),
  // A notice, not a failure: toasted as info when the backend retries a busy model on the next one.
  model_fallback: msg({ message: 'Auto changing to another model: {from} to {to}.' }),
  summarization_failed: msg({ message: 'Summarizing the transcript failed.' }),
  pdf_tool_timeout: msg({
    message: 'Building the PDF took too long and was stopped after {seconds} seconds.',
  }),
  pdf_pandoc_failed: msg({ message: 'Could not convert the summary for printing.' }),
  pdf_engine_no_output: msg({ message: 'The PDF could not be created.' }),
  pdf_missing_font: msg({ message: 'A font the PDF needs is missing.' }),
  pdf_asset_missing: msg({ message: 'A file the PDF template needs is missing: {asset}.' }),
  // The frame is ours; the engine's own error text rides in `detail` (see `detailOf`).
  latex_error: msg({
    message:
      '{more_count, plural, =0 {Something in the summary stopped the PDF from being built.} other {Something in the summary stopped the PDF from being built, along with # more problems.}}',
  }),
  // Gemini's own error text rides in `detail`.
  figure_boxes_failed: msg({
    message: "Gemini didn't say where the images are in the slides, so they were not cropped.",
  }),
  assignment_inputs_empty: msg({
    message: 'Nothing to send to Gemini — switch on a file or choose course material.',
  }),
  // Gemini's own error text rides in `detail`.
  assignment_generation_failed: msg({ message: "Gemini couldn't write this document." }),
  // Gemini's own error text rides in `detail`.
  file_text_failed: msg({ message: "Gemini couldn't read this assignment file." }),
  file_text_unreadable: msg({ message: 'The file "{file}" has no text that can be read.' }),
  drive_upload_failed: msg({ message: 'Uploading to Google Drive failed.' }),
  // A token refresh that never reached Google; the transport's own text rides in `detail`.
  drive_unreachable: msg({ message: "Couldn't reach Google Drive." }),
  drive_not_connected: msg({ message: 'Google Drive is not connected. Connect it in Settings.' }),
  drive_folder_not_configured: msg({
    message: 'No Google Drive folder is set. Choose one in Settings.',
  }),
  // Defender quarantined or locked the app's own files mid-run; the OS text is withheld on purpose.
  app_files_blocked: msg({
    message:
      "That's probably because Windows quarantined the app — restart the app and follow the instructions.",
  }),
  run_crashed: msg({ message: 'The run stopped unexpectedly on "{course}" / "{lecture}".' }),
  overview_file_not_found: msg({ message: "{file} was not found in the course's overview." }),

  // backend — course overview
  already_generated: msg({ message: 'Already generated.' }),
  no_snippets_found: msg({ message: 'Nothing was found to analyze in this course.' }),
  analysis_failed: msg({ message: 'Analyzing the collected passages failed.' }),
  empty_model_output: msg({
    message:
      '{provider, select, gemini {Gemini returned nothing. Try again.} other {The model returned nothing. Try again.}}',
  }),
  no_summaries_found: msg({ message: 'This course has no summaries yet.' }),

  // backend — merged PDFs; the merge's own error text rides in `detail`.
  merged_pdf_exists: msg({ message: 'A merged PDF titled "{title}" already exists.' }),
  merged_part_missing: msg({
    message:
      '{kind, select, recitation {{part, select, text {The recitation "{name}" has no summary text to merge.} other {The recitation "{name}" has no summary PDF to merge.}}} other {{part, select, text {The lecture "{name}" has no summary text to merge.} other {The lecture "{name}" has no summary PDF to merge.}}}}',
  }),
  merged_not_found: msg({ message: 'The merged summary "{name}" no longer exists.' }),
  merged_snapshot_missing: msg({
    message: 'The merged summary "{title}" has no saved text. Re-create the merge to summarize it.',
  }),
  merged_title_reserved: msg({
    message: '"{title}" is a reserved name. Choose another title.',
  }),
  merge_pdf_failed: msg({ message: 'The PDFs could not be merged.' }),
  merged_title_required: msg({
    message: 'The title has no characters that can be used in a file name.',
  }),

  // backend — the summary prompt's own sections
  summary_section_title_invalid: msg({
    message: 'A section title is one line of up to {max} characters.',
  }),
  summary_section_title_taken: msg({
    message: 'There is already a section titled "{title}".',
  }),
  summary_section_not_found: msg({ message: 'That section no longer exists.' }),
  summary_try_missing: msg({ message: 'The test summary of "{lecture}" is gone. Make a new one.' }),

  // database
  file_locked: msg({
    message:
      '{file, select, undefined {The file is open in another program. Close it and try again.} other {"{file}" is open in another program. Close it and try again.}}',
  }),
  folder_in_use: msg({
    message: 'A file inside "{name}" is open in another program. Close it and try again.',
  }),
  name_has_no_legal_characters: msg({
    message: '"{name}" has no characters that can be used in a folder name.',
  }),
  name_taken: msg({ message: 'A course or lecture named "{name}" already exists.' }),
  name_reserved: msg({
    message: '"{name}" is reserved for the course\'s own folders. Choose another name.',
  }),
  setting_may_not_contain_quotes: msg({
    message:
      '{field, select, moodle_site {The Moodle site may not contain line breaks, apostrophes or backslashes.} gemini_api_key {The API key may not contain line breaks or apostrophes.} groq_api_key {The API key may not contain line breaks or apostrophes.} other {That setting may not contain line breaks.}}',
  }),
  data_root_not_configured: msg({ message: 'No data folder is set. Choose one in Settings.' }),
  data_root_empty: msg({ message: 'Choose a data folder.' }),
  data_root_not_absolute: msg({ message: 'The data folder must be a full path: {path}.' }),
  data_root_not_a_directory: msg({ message: '{path} exists but is not a folder.' }),
  data_root_not_writable: msg({ message: '{path} cannot be written to.' }),
  create_dir_failed: msg({ message: 'Could not create "{path}".' }),
  rename_failed: msg({ message: 'Could not rename "{from}" to "{to}".' }),
  file_write_failed: msg({
    message: '{file, select, undefined {Could not save the file.} other {Could not save {file}.}}',
  }),
  file_read_failed: msg({
    message: '{file, select, undefined {Could not read the file.} other {Could not read {file}.}}',
  }),
  file_delete_failed: msg({ message: 'Could not delete {file}.' }),

  // downloader/server
  // `name`/`course` are reachable by the user (a typed row name), and auto's `courseUrl` by a course URL saved
  // unchecked; any other field is a caller bug.
  invalid_request: msg({
    message:
      "{field, select, name {That name can't be used as a folder name. Use letters or numbers, and no / or \\.} course {That course name can't be used as a folder name.} lecture {That lecture name can't be used as a folder name.} url {That link isn't valid. Paste a full address starting with http:// or https://.} courseUrl {That course link isn't a full address. Paste one starting with http:// or https://.} other {Something went wrong.}}",
  }),
  autodl_unreachable: msg({
    message: "The part of FastStudy that downloads recordings isn't responding. Restart the app.",
  }),
  database_store_failed: msg({ message: 'The downloaded file could not be stored.' }),
  run_unknown: msg({ message: 'That download run no longer exists.' }),
  run_not_paused: msg({ message: 'That download run is not paused.' }),
  download_tool_spawn_failed: msg({ message: "The download couldn't start." }),
  download_tool_failed: msg({ message: 'The download failed.' }),
  download_auth_failed: msg({
    message: 'The download was refused — the session has expired. Reconnect the account.',
  }),
  download_refused: msg({ message: 'The site refused this file.' }),
  recapture_reconnect_required: msg({
    message: 'The Moodle session expired. Reconnect the account and try again.',
  }),
  recapture_passcode_required: msg({ message: 'This recording needs a passcode.' }),
  recapture_unsupported: msg({ message: "This source can't be downloaded automatically." }),
  recapture_failed: msg({
    message: "Couldn't work out where to download this from. Try again.",
  }),
  job_unknown: msg({ message: 'That download has already finished.' }),
  job_not_restartable: msg({ message: 'That download can no longer be restarted.' }),
  folder_picker_unavailable: msg({
    message: 'Open the FastStudy app to choose a folder.',
  }),
  general_folder_missing: msg({
    message: 'The download folder {folder} no longer exists. Choose another folder.',
  }),
  general_folder_not_writable: msg({
    message: "FastStudy can't save into {folder}. Choose another folder.",
  }),
  general_folder_save_failed: msg({
    message: "The video downloaded, but it couldn't be saved into {folder}.",
  }),

  // lib/tools — the boot probe each service reports on `GET /tools`; no exit code: it means nothing to the user.
  tool_missing: msg({
    message:
      '{tool} is missing, so the parts of FastStudy that need it will fail. Reinstall FastStudy to fix this.',
  }),
  tool_timed_out: msg({
    message:
      "{tool} didn't respond within {seconds} seconds, so the parts of FastStudy that need it may fail.",
  }),
  tool_exited: msg({
    message:
      "{tool} doesn't run correctly, so the parts of FastStudy that need it will fail. Reinstall FastStudy to fix this.",
  }),
  tool_unusable: msg({
    message: "{tool} can't be started, so the parts of FastStudy that need it will fail.",
  }),

  // downloader/auto
  moodle_reconnect_required: msg({
    message: 'The Moodle session expired. Reconnect the account and try again.',
  }),
  // `challengeWindow` names the next step: solve the captcha on screen, just repeat, or wait it out
  // (`walled`: the window is up but still refused).
  site_blocked: msg({
    message:
      '{challengeWindow, select, captcha {The university site wants you to solve a captcha. Solve it in the window that opened, then try again.} ready {The university site checked the connection, and it passed. Try again.} walled {The university site is refusing requests right now. Wait a few minutes and try again.} false {The university site is refusing automated requests, and no browser window could open to get past it. Wait a few minutes and try again.} other {The university site is temporarily refusing automated requests. Wait a few minutes and try again.}}',
  }),
  moodle_upstream_error: msg({
    message: 'The university site had a temporary server error. Try again in a moment.',
  }),
  site_captcha_timeout: msg({
    message:
      "The captcha on the university site wasn't solved within 10 minutes. Solve it when its window opens, then try again.",
  }),
  site_unreachable: msg({
    message: '{host} could not be reached. Check your internet connection and try again.',
  }),
  moodle_busy: msg({
    message: 'The university site is busy with another request. Try again in a moment.',
  }),
  zoom_passcode_required: msg({
    message:
      '{reason, select, incorrect {The Zoom passcode is wrong. Enter it again.} other {This Zoom recording needs a passcode.}}',
  }),
  browser_missing: msg({
    message: 'No Chrome or Edge was found on this computer. Install Chrome and try again.',
  }),
  course_url_unsupported_site: msg({
    message: "That course link is not from your university's site ({site}): {url}.",
  }),
  moodle_site_not_configured: msg({
    message: 'No university is chosen yet. Choose yours in Settings.',
  }),
  moodle_site_unsupported: msg({
    message:
      "{reason, select, not_moodle {This address isn't a Moodle site. Check it and try again.} mobile_service_off {This university's Moodle doesn't allow signing in from the Moodle app, which FastStudy relies on.} maintenance {This university's Moodle is under maintenance right now. Try again later.} missing_function {This university's Moodle doesn't let the Moodle app read course contents ({function}), so FastStudy can't use it.} downloads_disabled {This university's Moodle doesn't let the Moodle app download files, so FastStudy can't use it.} videostream_unavailable {This university's Moodle doesn't let the Moodle app open its lecture videos. Other recordings and course files still work.} other {This university's Moodle can't be used with FastStudy.}}",
  }),
  course_url_not_course_page: msg({
    message:
      "That link isn't a course's main page. Copy the address that ends in course/view.php?id= and a number: {url}.",
  }),
  course_not_accessible: msg({
    message:
      "Your university account can't open that course. It may not exist, or you may not be enrolled in it: {url}.",
  }),
  course_url_no_id: msg({ message: "That course link doesn't point to a specific course: {url}." }),
  link_not_a_video: msg({
    message:
      '{ext, select, undefined {{url} is a web page, not a file. Open it in a browser and download it yourself.} other {{url} is a {ext} file, not a video. Open it in a browser and download it yourself.}}',
  }),
  link_dead: msg({
    message: '{url} no longer exists. Check the course page for a new link.',
  }),
  link_probe_inconclusive: msg({
    message:
      "Could not tell what {url} is — the site didn't answer usefully. Try again, or open the link in your browser and download it with the extension.",
  }),
  drive_not_shared: msg({
    message:
      'This Google Drive file is not shared publicly, or was removed. Open it in a browser and download it yourself.',
  }),
  drive_link_malformed: msg({ message: 'That is not a Google Drive file link: {url}.' }),
  expand_unsupported_host: msg({
    message: 'Only YouTube playlists can be opened up; {host} cannot.',
  }),
  playlist_list_failed: msg({ message: 'Could not list the playlist.' }),
  playlist_empty: msg({ message: 'That playlist has no entries.' }),
  // The original audio's own text (ffmpeg's) rides in `detail`.
  prepare_audio_failed: msg({ message: 'Could not prepare the audio for transcription.' }),
  source_has_no_audio: msg({ message: "The lecture's source has no audio track." }),
  videostream_no_mp4: msg({ message: "This lecture's video isn't a downloadable MP4 file." }),
  biu_video_missing: msg({
    message: "This lecture's video is no longer available in BIU's video store.",
  }),
  // Importing a local .mp4 into a lecture; `file` is the source's file name.
  import_source_missing: msg({
    message: "The file \u201c{file}\u201d couldn't be found. Choose it again.",
  }),
  import_source_not_a_file: msg({ message: '\u201c{file}\u201d is not a file.' }),
  import_source_not_mp4: msg({ message: '\u201c{file}\u201d is not an .mp4 file.' }),
  import_source_not_audio: msg({ message: '\u201c{file}\u201d is not a supported audio file.' }),
  import_source_is_link: msg({
    message: '“{file}” is a link, so it can’t be moved. Use Copy instead.',
  }),
  import_source_unreadable: msg({ message: "The file \u201c{file}\u201d couldn't be read." }),
  import_source_is_target: msg({ message: "\u201c{file}\u201d is already this lecture's video." }),
  // `kept` is where the original now lives in the lecture folder: the visible material.N.ext for a
  // material import, the hidden temp file for a video import.
  import_source_stranded: msg({
    message:
      "Moving the file failed. The original is kept in the lecture's folder as \u201c{kept}\u201d.",
  }),
  // The OS's own error text rides in `detail`.
  video_import_failed: msg({ message: "Couldn't import \u201c{file}\u201d." }),
  audio_import_failed: msg({ message: "Couldn't import the audio file." }),
  audio_type_unsupported: msg({ message: ".{ext} audio files aren't supported." }),
  // Moving a material into the source slot (temporary migration, docs/MIGRATIONS.md); `file` is the existing source's name.
  source_exists: msg({ message: 'This lecture already has a source: {file}.' }),
  material_not_a_source: msg({
    message: "\u201c{file}\u201d can't be a source: .{ext} isn't a video or audio type.",
  }),
  // Importing a local material file into a lecture; `ext` is the refused extension, `detail` the OS's text.
  material_type_unsupported: msg({
    message: "\u201c{file}\u201d can't be added: .{ext} files aren't supported as materials.",
  }),
  material_extension_missing: msg({
    message: "\u201c{file}\u201d has no file extension, so it can't be added as a material.",
  }),
  material_import_failed: msg({ message: "Couldn't add the material file." }),
  zoom_no_media_request: msg({
    message:
      'No video was captured on that Zoom page. The passcode or the player may need a manual start.',
  }),
  zoom_browser_closed: msg({
    message: 'The Zoom window was closed during the capture. Try the download again.',
  }),
  zoom_captcha_unsupported: msg({
    message: 'Zoom asked for a captcha, and solving it is only supported on Windows and macOS.',
  }),
  zoom_captcha_timeout: msg({
    message: "The Zoom captcha wasn't solved within 10 minutes. Try the download again.",
  }),
  recording_strategy_unsupported: msg({ message: "This recording type can't be downloaded." }),
  xvfb_unavailable: msg({ message: "Couldn't start capturing the Zoom recording. Try again." }),
  moodle_login_timeout: msg({ message: 'The Moodle login timed out. Try connecting again.' }),
  moodle_login_abandoned: msg({
    message: 'The login window was closed before login finished. Connect again.',
  }),
  moodle_login_not_pending: msg({ message: 'No login is in progress. Connect again.' }),
  moodle_ws_error: msg({ message: 'Moodle refused the request.' }),
  no_window_waiting: msg({ message: 'No Chrome window is waiting on a captcha anymore.' }),

  // electron/ settings IPC (the first five share spellings and params with database/)
  unknown_setting: msg({
    message: 'The setting "{field}" isn\'t recognized, so it wasn\'t saved.',
  }),
  setting_must_be_string: msg({ message: 'The setting "{field}" must be text.' }),
  setting_must_be_boolean: msg({ message: 'The setting "{field}" must be on or off.' }),
  setting_must_be_integer: msg({ message: 'The setting "{field}" must be a whole number.' }),
  setting_invalid_choice: msg({
    message: '"{value}" is not an allowed value for the setting "{field}".',
  }),
  setting_out_of_range: msg({
    message: 'The setting "{field}" must be between {min} and {max}.',
  }),

  // electron/ phones IPC; `services/phones.ts` hands the gateway's own reason over as `detail`.
  gateway_pair_failed: msg({ message: "Couldn't start pairing a phone." }),
}

// The transient Gemini rows without their "try again" advice, for a failure whose `RetryLine` is
// already counting down to the retry. Keyed by the codes `is_transient` retries.
const RETRYING: Record<string, MessageDescriptor> = {
  gemini_quota_exhausted: msg({ message: "Gemini's rate limit was reached." }),
  gemini_overloaded: msg({
    message:
      '{model, select, undefined {The Gemini model is under high demand right now.} other {The model {model} is under high demand right now.}}',
  }),
  gemini_timeout: msg({
    message:
      '{model, select, undefined {The Gemini model did not respond for {seconds} seconds, so the request was stopped.} other {The model {model} did not respond for {seconds} seconds, so the request was stopped.}}',
  }),
  gemini_unreachable: msg({
    message:
      '{model, select, undefined {Could not reach Gemini. Check your internet connection.} other {Could not reach the model {model}. Check your internet connection.}}',
  }),
}

// The row a failure renders: the catalog row, except a transient Gemini failure with a waiting retry,
// where "try again" would contradict the countdown. A daily quota never retries, so it keeps its row.
export function rowFor(failure: ServiceFailure): MessageDescriptor | null {
  const retrying = failure.code && RETRYING[failure.code]
  if (retrying && failure.retry && failure.params?.scope !== 'daily') return retrying
  return serviceErrorRow(failure.code)
}

// What a pipeline-failure toast names: the step that failed and the lecture, assignment or overview
// branch it failed on. `step` is the run record's step; an overview branch has a phase and a course only.
export type FailedRun =
  | { kind: 'lecture'; step: string; course: string; lecture: string }
  | { kind: 'assignment'; step: string; course: string; assignment: string }
  | { kind: 'overview'; phase: string | null | undefined; title: string; course: string }

// The transient Gemini codes' reasons, written to complete "… because {reason}." without advice: the
// toast is one sentence, and "try again" would contradict a retry already counting down.
const TOAST_REASONS: Record<string, MessageDescriptor> = {
  gemini_overloaded: msg({
    message:
      '{model, select, undefined {the Gemini model is under high demand} other {the model {model} is under high demand}}',
  }),
  gemini_timeout: msg({
    message:
      '{model, select, undefined {the Gemini model did not respond for {seconds} seconds} other {the model {model} did not respond for {seconds} seconds}}',
  }),
  gemini_unreachable: msg({
    message:
      '{model, select, undefined {Gemini could not be reached} other {the model {model} could not be reached}}',
  }),
  gemini_quota_exhausted: msg({
    message:
      "{scope, select, daily {Gemini's daily quota is used up until midnight Pacific time} other {Gemini's rate limit was reached}}",
  }),
}

// What failed, per run kind; only the steps that call Gemini have a clause of their own. Kept out of a
// `code: msg(` map, which `errorCodeDrift.test.ts` reads as the catalog's codes.
const LECTURE_SUBJECT = msg({
  message:
    '{step, select, summarize {The summary failed for "{lecture}" in "{course}"} other {The run failed for "{lecture}" in "{course}"}}',
})
const ASSIGNMENT_SUBJECT = msg({
  message:
    '{step, select, intuition {The intuition guide failed for assignment "{assignment}" in "{course}"} solution {The full solution failed for assignment "{assignment}" in "{course}"} other {The run failed for assignment "{assignment}" in "{course}"}}',
})
const OVERVIEW_SUBJECT = msg({
  message:
    '{phase, select, analyze {Analyzing "{title}" failed in the course "{course}"} other {Generating "{title}" failed in the course "{course}"}}',
})
const TOAST_SUBJECTS = {
  lecture: LECTURE_SUBJECT,
  assignment: ASSIGNMENT_SUBJECT,
  overview: OVERVIEW_SUBJECT,
}

const TOAST_SENTENCE = msg({ message: '{subject} because {reason}.' })

// First-strong isolation, so a Latin name or model inside a Hebrew sentence (or the reverse) keeps its
// own direction without reordering the words around it — the plain-string form of `<bdi>`.
const isolate = (value: string) => `\u2068${value}\u2069`

// User-chosen names a failure's params can carry; third-party `detail` text is isolated by its renderer.
const NAME_KEYS = ['name', 'lecture', 'course', 'assignment', 'title', 'folder', 'file']

// One sentence naming the failed step, what it ran on and why, for a transient Gemini failure's toast;
// null for any other code, which keeps the lead + headline form.
export function failedRunSentence(failure: ServiceFailure, run: FailedRun): string | null {
  const reasonRow = failure.code ? TOAST_REASONS[failure.code] : undefined
  if (!reasonRow) return null
  const params = present(failure.params ?? {}, failure.code)
  if (typeof params.model === 'string') params.model = isolate(params.model)
  const reason = i18n._(reasonRow.id, params, { message: reasonRow.message })
  const names =
    run.kind === 'lecture'
      ? { step: run.step, lecture: isolate(run.lecture) }
      : run.kind === 'assignment'
        ? { step: run.step, assignment: isolate(run.assignment) }
        : { phase: run.phase ?? 'other', title: isolate(run.title) }
  const subjectRow = TOAST_SUBJECTS[run.kind]
  const subject = i18n._(
    subjectRow.id,
    { ...names, course: isolate(run.course) },
    { message: subjectRow.message },
  )
  return i18n._(TOAST_SENTENCE.id, { subject, reason }, { message: TOAST_SENTENCE.message })
}

// The headline for a failure with no catalog row; its English prose rides beneath as the detail.
const FALLBACK = msg({ message: 'Something went wrong.' })

// Whether a failure's code has no row, so it renders the generic headline.
export function isUnmapped(failure: ServiceFailure): boolean {
  return serviceErrorRow(failure.code) === null
}

// The catalog row for a code, or null when it has none — the caller then renders the generic headline.
export function serviceErrorRow(code: string | null | undefined): MessageDescriptor | null {
  return (code && MESSAGES[code]) || null
}

// Codes whose optional param adds a sentence of its own under the headline.
const HINTS: Record<string, (params: ErrorParams) => MessageDescriptor | null> = {
  site_unreachable: (params) => (params.proxy ? PROXY_HINT : null),
}

const PROXY_HINT = msg({
  message:
    'A proxy is set on this computer, and the app may not reach the site through it. Try another network or turn the proxy off.',
})

// Third-party text to print verbatim: the reserved `detail` param, or, for `latex_error`, the TeX
// engine's own words, which arrive as named values rather than under `detail`.
function detailOf(code: string, params: ErrorParams): string | null {
  if (code === 'latex_error') {
    const at = typeof params.at === 'string' ? params.at : ''
    const where = params.line == null ? at : `l.${params.line} ${at}`.trim()
    return [params.message, where].filter(Boolean).join('\n') || null
  }
  return typeof params.detail === 'string' && params.detail ? params.detail : null
}

// A null param must fall to a message's `undefined` branch like an absent one, so both spellings
// of "nothing to say" pick the same clause.
function present(params: ErrorParams, code?: string | null): ErrorParams {
  // ICU select keys cannot hold a dot, so `file` ("summary.md" | "summary.pdf") selects through `part`.
  if (code === 'merged_part_missing')
    params = { ...params, part: params.file === 'summary.md' ? 'text' : 'pdf' }
  const modelKeys = code === 'model_fallback' ? ['from', 'to'] : ['model']
  return Object.fromEntries(
    Object.entries(params)
      .filter(([, v]) => v != null)
      .map(([k, v]) => [
        k,
        modelKeys.includes(k) && typeof v === 'string'
          ? modelDisplayName(v)
          : NAME_KEYS.includes(k) && typeof v === 'string'
            ? isolate(v)
            : v,
      ]),
  )
}

// The sentence a failure reads as. An unknown code — or none at all — gets the translated generic
// headline with the service's English prose beneath as the detail, so a failure always says something real.
export function resolveServiceError(failure: ServiceFailure): ResolvedFailure {
  const params = failure.params ?? {}
  const row = rowFor(failure)
  if (!row) {
    return {
      headline: i18n._(FALLBACK),
      detail: failure.message.trim() ? failure.message : null,
      hint: null,
    }
  }
  const hintRow = HINTS[failure.code as string]?.(params)
  // The id/values form, not `_(descriptor)`: the descriptor carries no values of its own, and the
  // ones it does carry would win over the failure's (`@lingui/core`'s `_`).
  return {
    headline: i18n._(row.id, present(params, failure.code), { message: row.message }),
    detail: detailOf(failure.code as string, params),
    hint: hintRow ? i18n._(hintRow) : null,
  }
}

// One-string form, for an attribute that cannot hold markup (a `title` tooltip).
export function serviceErrorText(failure: ServiceFailure): string {
  const { headline, detail, hint } = resolveServiceError(failure)
  return [headline, hint, detail].filter(Boolean).join('\n')
}

// What identifies a failure for "report it once" dedupe: the facts, not their wording, so a locale
// switch mid-run does not re-announce everything.
export function failureId(failure: ServiceFailure): string {
  return `${failure.code ?? ''}|${JSON.stringify(failure.params ?? {})}|${failure.message}`
}
