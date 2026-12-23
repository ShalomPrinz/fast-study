import { MATERIAL_EXTS, MATERIAL_MIME } from '@faststudy/materials';
import { SOURCE_AUDIO_EXTS, SOURCE_AUDIO_MIME } from '@faststudy/materials/sources';

// What a filename says the file is. Shared by every probe that ends up holding a name —
// one table, so a Drive link and a plain URL can never disagree about what a .mp4 is.

// A name counts only with an extension: that is what routing reads, and it rejects the page
// titles Drive serves ("Sign in", "Virus scan warning") for a file not readable anonymously.
export const NAMED_FILE = /^(.+)\.([A-Za-z0-9]{1,5})$/;

// Containers yt-dlp actually produces here; anything else it cannot turn into video.mp4.
const VIDEO_EXTENSIONS = new Set(['mp4', 'mkv', 'mov', 'webm', 'm4v', 'avi']);

const AUDIO_EXT_SET = new Set(SOURCE_AUDIO_EXTS);
// mime -> ext, for a file named without one; the shared table's own spelling wins over aliases.
const AUDIO_EXT_BY_MIME = new Map(Object.entries(SOURCE_AUDIO_MIME).map(([e, m]) => [m, e]));

const extOfName = (filename) => NAMED_FILE.exec(String(filename ?? ''))?.[2]?.toLowerCase();

/** A filename's extension without its dot, as spelled, or null when it has none (a web page). */
export function extOf(filename) {
  const dot = filename ? filename.lastIndexOf('.') : -1;
  return dot > 0 ? filename.slice(dot + 1) : null;
}

/**
 * The audio extension a file lands under, or null when it is no source audio: a listed filename
 * extension, else a listed `audio/*` type for a name with none. An unlisted audio type (amr) is null.
 * @param {string|null|undefined} mime
 * @param {string|null|undefined} filename
 * @returns {string|null} extension without the dot, from `SOURCE_AUDIO_EXTS`
 */
export function audioExt(mime, filename) {
  const named = extOfName(filename);
  if (named && AUDIO_EXT_SET.has(named)) return named;
  const fromMime = AUDIO_EXT_BY_MIME.get(
    String(mime ?? '')
      .split(';')[0]
      .trim()
      .toLowerCase(),
  );
  return fromMime && !named ? fromMime : null;
}

/**
 * A filename the server can keep the audio extension from: the name as is when it already carries
 * one, else `<name>.<ext>`.
 * @param {string|null|undefined} filename
 * @param {string} ext
 * @returns {string}
 */
export function withAudioExt(filename, ext) {
  const name = String(filename ?? '').trim() || 'audio';
  return extOfName(name) === ext ? name : `${name}.${ext}`;
}

/**
 * 'video' (yt-dlp) for a video filename, 'audio' for a source-audio one, else null: a probe can't
 * tell whether any other file is a material, an assignment or something else, so it never claims one.
 * @param {string|null} filename
 * @returns {'video'|'audio'|null}
 */
export function classifyFilename(filename) {
  const ext = extOfName(filename);
  if (!ext) return null;
  if (AUDIO_EXT_SET.has(ext)) return 'audio';
  return VIDEO_EXTENSIONS.has(ext) ? 'video' : null;
}

/**
 * Filename out of a `Content-Disposition` header, or null. Handles both the plain
 * `filename="L1.zip"` and the RFC 5987 `filename*=UTF-8''L1.zip` form used for non-ASCII names.
 * @param {string|null|undefined} header
 * @returns {string|null}
 */
export function filenameFromDisposition(header) {
  if (!header) return null;
  const ext = /filename\*=\s*[^']*''([^;]+)/i.exec(header);
  if (ext) {
    // A stray % in the header makes decodeURIComponent throw; an arbitrary host can send one, and
    // a malformed name is a reason to fall through to the plain form, never to fail the probe.
    let decoded;
    try {
      decoded = decodeURIComponent(ext[1].trim());
    } catch {
      decoded = '';
    }
    if (NAMED_FILE.test(decoded)) return decoded;
  }
  const plain = /filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;]+)/i.exec(header);
  const name = (plain?.[1] ?? plain?.[2] ?? '').trim();
  return NAMED_FILE.test(name) ? name : null;
}

const MATERIAL_EXT_SET = new Set(MATERIAL_EXTS);

/**
 * Why a Moodle file cannot land as a material, or null when it can. The extension decides; the
 * mimetype stands in only when there is no filename at all.
 * @param {string|null|undefined} filename
 * @param {string|null|undefined} mimetype
 * @returns {{code:string, params:{file:string, ext:string}}|null}
 */
export function materialTypeRefusal(filename, mimetype) {
  const file = String(filename ?? '');
  if (!file) {
    const mime = String(mimetype ?? '').toLowerCase();
    if (Object.values(MATERIAL_MIME).includes(mime)) return null;
    return { code: 'material_extension_missing', params: { file, ext: '' } };
  }
  const dot = file.lastIndexOf('.');
  const ext = dot > 0 ? file.slice(dot + 1).toLowerCase() : '';
  if (!ext) return { code: 'material_extension_missing', params: { file, ext } };
  return MATERIAL_EXT_SET.has(ext)
    ? null
    : { code: 'material_type_unsupported', params: { file, ext } };
}
