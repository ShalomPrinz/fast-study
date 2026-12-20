import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { SOURCE_AUDIO_EXTS } from '@faststudy/materials/sources';
import { DATABASE_URL, VIDEO_FILENAME, MATERIAL_TEMP_FILENAME } from '../config.js';
import { emitLog, emitError } from '../progress.js';
import { peerHeaders } from '@faststudy/runtime';
import { openPutStream } from '../streamUpload.js';
import { reportVideoArrived, requestAssignmentTranscription } from './backend.js';

// All DATABASE_URL I/O lives here. Contract details (video PUT wipes derived
// artifacts vs appending /materials, /tree reshape, notify) in docs/DATABASE.md.

// A store that didn't happen, in the one shape both its channels carry: the 502 body of
// /upload-pdf and a job's terminal failure (docs/JOBS.md). `error` stays the database's own text.
function storeFailed(detail) {
  return { error: detail, code: 'database_store_failed', params: { detail } };
}

// A database refusal: its own code/params pass through as-is (the frontend already catalogs them);
// `database_store_failed` is only for a body that carries no code.
function refused(body, status) {
  const error = body?.error ?? `HTTP ${status}`;
  if (!body?.code) return storeFailed(error);
  return { error, code: body.code, params: body.params ?? {} };
}

// /tree returns rich lecture/recitation objects; the popup only wants the names and each course's
// resolved `lectures_only`.
// A name holds content when a `/tree` file exists or it has a `sourceAudio` (no `files` entry), i.e. what a new source wipes.
const withContent = (items) =>
  (items ?? [])
    .filter(
      (i) => i.sourceAudio != null || Object.values(i.files ?? {}).some((f) => f?.exists === true),
    )
    .map((i) => i.name);

export async function listCourses() {
  const res = await fetch(`${DATABASE_URL}/tree`, { headers: peerHeaders() });
  if (!res.ok) throw new Error(`database /tree returned ${res.status}`);
  const tree = await res.json();
  return tree.map((c) => ({
    name: c.name,
    lectures_only: c.lectures_only === true,
    lectures: (c.lectures ?? []).map((l) => l.name),
    recitations: (c.recitations ?? []).map((r) => r.name),
    lecturesWithContent: withContent(c.lectures),
    recitationsWithContent: withContent(c.recitations),
  }));
}

// The live global course-structure mode, `{course_structure}` — what a course not in the tree yet resolves to.
export async function getCourseStructure() {
  const res = await fetch(`${DATABASE_URL}/course_structure`, { headers: peerHeaders() });
  if (!res.ok) throw new Error(`database /course_structure returned ${res.status}`);
  const { course_structure } = await res.json();
  return { course_structure };
}

// Create the course so the extension can target a new one; 409 `name_taken` means it exists, also success.
// Null on success, else the refusal body. Throws on a network error.
export async function ensureCourse(course) {
  const res = await fetch(`${DATABASE_URL}/courses`, {
    method: 'POST',
    headers: peerHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ name: course, source_url: null }),
  });
  if (res.ok) {
    emitLog(`📁 Created course ${course}`);
    return null;
  }
  const body = await res.json().catch(() => null);
  if (res.status === 409 && body?.code === 'name_taken') return null;
  const failure = refused(body, res.status);
  emitError(`❌ Creating course ${course} failed: ${failure.error}`);
  return failure;
}

// The video PUT URL. `source` is the discovery row's ref, stored as the lecture's video source
// (a fresh PUT replaces it); a download from no row sends none, which clears it.
export function videoUrl(course, lecture, kind, source = null) {
  let url = `${DATABASE_URL}/courses/${encodeURIComponent(course)}/lectures/${encodeURIComponent(lecture)}/video?kind=${encodeURIComponent(kind)}`;
  if (source) url += `&source=${encodeURIComponent(source)}`;
  return url;
}

// The audio PUT URL: the lecture's original audio, stored as `source_audio.<ext>`; `ext` (no dot) is required.
export function audioUrl(course, lecture, kind, ext, source = null) {
  let url = `${DATABASE_URL}/courses/${encodeURIComponent(course)}/lectures/${encodeURIComponent(lecture)}/audio?ext=${encodeURIComponent(ext)}&kind=${encodeURIComponent(kind)}`;
  if (source) url += `&source=${encodeURIComponent(source)}`;
  return url;
}

// Asks the database whether a source could be placed now (`.../video/check` or `.../audio/check`; creates nothing).
// Null on 204, else the job's failure: its own refusal, or `database_store_failed` when unreachable.
async function checkSource(url, tool, signal) {
  try {
    const res = await fetch(url, { headers: peerHeaders(), signal });
    if (res.status === 204) return null;
    const failure = refused(await res.json().catch(() => null), res.status);
    emitError(`❌ ${tool} not started, the database refused the target: ${failure.error}`);
    return failure;
  } catch (err) {
    if (signal?.aborted) return null; // the caller sees the abort itself
    const reason = err.cause?.message ?? err.message;
    emitError(`❌ ${tool} not started, the database check failed: ${reason}`);
    return storeFailed(reason);
  }
}

export function checkVideo(course, lecture, kind, tool, signal) {
  return checkSource(
    videoUrl(course, lecture, kind).replace('/video?', '/video/check?'),
    tool,
    signal,
  );
}

export function checkAudio(course, lecture, kind, ext, tool, signal) {
  return checkSource(
    audioUrl(course, lecture, kind, ext).replace('/audio?', '/audio/check?'),
    tool,
    signal,
  );
}

// Streams the temp `file` to a source PUT, removing the temp dir either way; never throws (null, else the failure).
// Only a source PUT announces itself to the backend's auto-run policy; a material POST starts nothing.
async function putTempSource(url, file, tempDir, course, lecture, kind, tool, label) {
  try {
    // duplex: 'half' is required when a fetch body is a stream (undici).
    const res = await fetch(url, {
      method: 'PUT',
      headers: peerHeaders({ 'Content-Type': 'application/octet-stream' }),
      body: Readable.toWeb(fs.createReadStream(path.join(tempDir, file))),
      duplex: 'half',
    });
    let body = null;
    try {
      body = await res.json();
    } catch {}
    if (!res.ok) {
      const failure = refused(body, res.status);
      emitError(`❌ ${tool} upload to database failed: ${failure.error}`);
      return failure;
    }
    emitLog(`✅ Uploaded ${label} to database (${course}/${lecture}, kind=${kind})`);
    notifyFrontend(['tree']);
    reportVideoArrived(course, lecture, kind);
    return null;
  } catch (err) {
    // undici's message is a bare "fetch failed"; the cause (a missing file, a reset) is the reason.
    const reason = err.cause?.message ?? err.message;
    emitError(`❌ ${tool} upload to database failed: ${reason}`);
    return storeFailed(reason);
  } finally {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
  }
}

// The temp video.mp4 → the video PUT.
export function uploadVideo(tempDir, course, lecture, kind, tool, source = null) {
  const url = videoUrl(course, lecture, kind, source);
  return putTempSource(url, VIDEO_FILENAME, tempDir, course, lecture, kind, tool, VIDEO_FILENAME);
}

// The temp `file` (keeps the original extension `ext`) → the audio PUT, which stores `source_audio.<ext>`.
export function uploadAudio(tempDir, file, course, lecture, kind, ext, tool, source = null) {
  const url = audioUrl(course, lecture, kind, ext, source);
  return putTempSource(url, file, tempDir, course, lecture, kind, tool, `source_audio.${ext}`);
}

// Forward already-fetched audio bytes (`/upload-file`) to the audio PUT. Throws on a network error (route → 500);
// returns the failure body on a database-level failure (route → 502).
export async function uploadAudioBytes(buf, course, lecture, kind, ext) {
  const res = await fetch(audioUrl(course, lecture, kind, ext), {
    method: 'PUT',
    headers: peerHeaders({ 'Content-Type': 'application/octet-stream' }),
    body: buf,
  });
  let body = null;
  try {
    body = await res.json();
  } catch {}
  if (!res.ok) {
    const failure = refused(body, res.status);
    emitError(`❌ Audio upload to database failed: ${failure.error}`);
    return failure;
  }
  emitLog(`✅ Uploaded source_audio.${ext} to database (${course}/${lecture}, kind=${kind})`);
  notifyFrontend(['tree']);
  reportVideoArrived(course, lecture, kind);
  return null;
}

// A source PUT whose body is written to `input`: `finish()` ends it (after a clean exit only), `abort()`
// drops it so the database discards the partial. `outcome` is null or the job's failure, maybe before the body ends.
function openSourceStream(url, label, course, lecture, kind, tool, onBytes) {
  const put = openPutStream(url, peerHeaders({ 'Content-Type': 'application/octet-stream' }), {
    onBytes,
  });
  let dropped = false;
  const outcome = put.outcome.then((res) => {
    if (dropped) return storeFailed('upload aborted'); // our own abort: nobody reads it, nothing to log
    if (res.error !== undefined) {
      emitError(`❌ ${tool} upload to database failed: ${res.error}`);
      return storeFailed(res.error);
    }
    if (!res.ok) {
      const failure = refused(res.body, res.status);
      emitError(`❌ ${tool} upload to database failed: ${failure.error}`);
      return failure;
    }
    emitLog(`✅ Uploaded ${label} to database (${course}/${lecture}, kind=${kind})`);
    notifyFrontend(['tree']);
    reportVideoArrived(course, lecture, kind);
    return null;
  });
  return {
    ...put,
    outcome,
    abort: () => {
      dropped = true;
      put.abort();
    },
  };
}

export function openVideoStream(course, lecture, kind, tool, source = null, onBytes = () => {}) {
  const url = videoUrl(course, lecture, kind, source);
  return openSourceStream(url, VIDEO_FILENAME, course, lecture, kind, tool, onBytes);
}

export function openAudioStream(
  course,
  lecture,
  kind,
  ext,
  tool,
  source = null,
  onBytes = () => {},
) {
  const url = audioUrl(course, lecture, kind, ext, source);
  return openSourceStream(url, `source_audio.${ext}`, course, lecture, kind, tool, onBytes);
}

/** The source-audio extension (no dot, lowercase) of a file name or URL path, or null when it is not a listed one. */
export function audioExtOf(...names) {
  for (const name of names) {
    if (typeof name !== 'string' || !name) continue;
    let pathname = name;
    try {
      pathname = new URL(name).pathname;
    } catch {}
    const ext = path.extname(pathname).slice(1).toLowerCase();
    if (SOURCE_AUDIO_EXTS.includes(ext)) return ext;
  }
  return null;
}

// Add refs to a course's skip set (`POST /courses/{c}/skipped`, idempotent). Throws on a network
// error or a refusal; the caller decides whether that matters.
export async function addSkipped(course, refs) {
  const res = await fetch(`${DATABASE_URL}/courses/${encodeURIComponent(course)}/skipped`, {
    method: 'POST',
    headers: peerHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ add: refs }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.code ?? `HTTP ${res.status}`);
  }
}

// The appending /materials URL. `source` is the discovery row's ref, stored as the material's
// identity so the frontend can match the row; a download from no row sends none.
// `filename` is the original name (display, and the database's disk extension); none sends none.
export function materialsUrl(course, lecture, kind, source = null, filename = null) {
  let url = `${DATABASE_URL}/courses/${encodeURIComponent(course)}/lectures/${encodeURIComponent(lecture)}/materials?kind=${encodeURIComponent(kind)}`;
  if (source) url += `&source=${encodeURIComponent(source)}`;
  if (filename) url += `&filename=${encodeURIComponent(filename)}`;
  return url;
}

// The assignment-files URL; `source` is the row's ref, `filename` the original name.
export function assignmentFilesUrl(course, assignment, source = null, filename = null) {
  let url = `${DATABASE_URL}/courses/${encodeURIComponent(course)}/assignments/${encodeURIComponent(assignment)}/files`;
  const query = [];
  if (filename) query.push(`filename=${encodeURIComponent(filename)}`);
  if (source) query.push(`source=${encodeURIComponent(source)}`);
  if (query.length) url += `?${query.join('&')}`;
  return url;
}

// Stream the temp file to `url`, removing the temp dir either way. Never throws: null on
// success, else the job's failure. `where` names the destination in the log.
async function postTempFile(url, tempDir, tool, where, onStored = null) {
  const file = path.join(tempDir, MATERIAL_TEMP_FILENAME);
  try {
    // duplex: 'half' is required when a fetch body is a stream (undici).
    const res = await fetch(url, {
      method: 'POST',
      headers: peerHeaders({ 'Content-Type': 'application/octet-stream' }),
      body: Readable.toWeb(fs.createReadStream(file)),
      duplex: 'half',
    });
    let body = null;
    try {
      body = await res.json();
    } catch {}
    if (!res.ok) {
      const failure = refused(body, res.status);
      emitError(`❌ ${tool} upload to database failed: ${failure.error}`);
      return failure;
    }
    emitLog(`✅ Uploaded ${body?.name} to database (${where})`);
    notifyFrontend(['tree']);
    onStored?.(body);
    return null;
  } catch (err) {
    // undici's message is a bare "fetch failed"; the cause (a missing file, a reset) is the reason.
    const reason = err.cause?.message ?? err.message;
    emitError(`❌ ${tool} upload to database failed: ${reason}`);
    return storeFailed(reason);
  } finally {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
  }
}

// Stream the temp file to the appending /materials.
export function uploadMaterial(
  tempDir,
  course,
  lecture,
  kind,
  tool,
  source = null,
  filename = null,
) {
  const url = materialsUrl(course, lecture, kind, source, filename);
  return postTempFile(url, tempDir, tool, `${course}/${lecture}, kind=${kind}`);
}

// Stream the temp file to the assignment-files route; `assignment` rides in the job's lecture slot.
export function uploadAssignmentFile(
  tempDir,
  course,
  assignment,
  tool,
  source = null,
  filename = null,
) {
  const url = assignmentFilesUrl(course, assignment, source, filename);
  // The database answers the effective {assignment, name}, which can differ from what was asked.
  return postTempFile(url, tempDir, tool, `${course}/Assignments/${assignment}`, (stored) =>
    requestAssignmentTranscription(
      course,
      stored?.assignment ?? assignment,
      stored?.name ?? filename,
    ),
  );
}

// Forward already-fetched bytes (a PDF unless `filename`/`contentType` say otherwise) to /materials. Throws on a network error (route → 500);
// returns the failure body on a database-level failure (route → 502).
export async function uploadPdf(
  buf,
  course,
  lecture,
  kind,
  filename = null,
  contentType = 'application/pdf',
) {
  const url = materialsUrl(course, lecture, kind, null, filename);
  const res = await fetch(url, {
    method: 'POST',
    headers: peerHeaders({ 'Content-Type': contentType }),
    body: buf,
  });
  let body = null;
  try {
    body = await res.json();
  } catch {}
  if (!res.ok) {
    const failure = refused(body, res.status);
    emitError(`❌ PDF upload to database failed: ${failure.error}`);
    return failure;
  }
  emitLog(`✅ Uploaded ${body?.name} to database (${course}/${lecture}, kind=${kind})`);
  notifyFrontend(['tree']);
  return null;
}

// Non-blocking ping tagged with the topics that changed (vocabulary: database/docs/EVENTS.md); silent
// on failure so a download still counts as done when the frontend is down.
export function notifyFrontend(topics) {
  fetch(`${DATABASE_URL}/notify`, {
    method: 'POST',
    headers: peerHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ topics }),
  }).catch(() => {});
}
