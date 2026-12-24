import { VideoExtractor } from './VideoExtractor.js';
import { isRecording } from '../discovery/moodleCourse.js';
import { UnsupportedError, fetchUpstream } from '../lib/errors.js';
import { cacheProbe, getProbe } from '../core/probeCache.js';
import { replayOr } from '../core/replayCache.js';
import { audioTarget, toTarget } from '../core/targets.js';
import { PROBE_TIMEOUT_MS } from '../lib/probeUrl.js';
import { NAMED_FILE, classifyFilename, extOf, filenameFromDisposition } from '../lib/fileMedia.js';

// Hosts that serve Google Drive file links. Anything else isn't Drive.
const DRIVE_HOSTS = new Set(['drive.google.com', 'docs.google.com']);

// hostname of a URL, or null if it isn't a parseable absolute URL — lets canHandle
// probe an arbitrary externalUrl (or undefined) without throwing.
function safeUrl(url) {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

// A Drive URL pointing at one video file.
function isDriveFileUrl(url) {
  const u = safeUrl(url);
  if (!u || !DRIVE_HOSTS.has(u.hostname)) return false;
  if (/^\/file\/d\/[^/]+/.test(u.pathname)) return true;
  return (u.pathname === '/open' || u.pathname === '/uc') && !!u.searchParams.get('id');
}

/**
 * Drive file id out of the three single-file URL shapes, or null.
 * @param {string} url
 * @returns {string|null}
 */
export function driveFileId(url) {
  const u = safeUrl(url);
  if (!u || !DRIVE_HOSTS.has(u.hostname)) return null;
  const m = /^\/file\/d\/([^/]+)/.exec(u.pathname);
  if (m) return decodeURIComponent(m[1]);
  if (u.pathname === '/open' || u.pathname === '/uc') return u.searchParams.get('id') || null;
  return null;
}

/** The anonymous direct-download URL for a file id — what both the probe and `server/` fetch. */
export function driveDownloadUrl(fileId) {
  return `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}`;
}

/**
 * Filename out of a Drive HTML page, or null: the confirm interstitial a large file answers
 * with names it in `uc-name-size`/the virus-scan sentence, and `/view` puts it in the `<title>`.
 * @param {string} html
 * @returns {string|null}
 */
export function filenameFromHtml(html) {
  const text = String(html ?? '');
  const candidates = [
    /class="uc-name-size"[^>]*>\s*<a[^>]*>([^<]+)<\/a>/i.exec(text)?.[1],
    /([^\s<>"]+) \([\d.]+[KMG]?\) is too large/i.exec(text)?.[1],
    /<title>([^<]*)<\/title>/i.exec(text)?.[1]?.replace(/\s*-\s*Google Drive\s*$/i, ''),
  ];
  for (const c of candidates) {
    const name = c?.trim();
    if (name && NAMED_FILE.test(name)) return name;
  }
  return null;
}

// A mid-body network failure or the probe's timeout must surface as site_unreachable, not read as
// an empty page (→ "unshared"); undici's body error ("terminated") is reshaped as a fetch failure.
async function bodyText(res) {
  try {
    return await res.text();
  } catch (err) {
    const host = new URL(res.url || driveDownloadUrl('')).hostname;
    if (err?.name === 'TimeoutError') throw Object.assign(err, { host });
    if (err instanceof TypeError && /^(terminated|fetch failed)$/.test(err.message))
      throw Object.assign(new TypeError('fetch failed', { cause: err }), { host });
    return '';
  }
}

// The file's real name without an API key: direct-download's Content-Disposition, else the large-
// file confirm interstitial, else `/view`'s <title>. Each fetch is bounded by PROBE_TIMEOUT_MS.
async function fetchDriveFilename(fileId) {
  const res = await fetchUpstream(driveDownloadUrl(fileId), {
    signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
  });
  const fromHeader = filenameFromDisposition(res.headers.get('content-disposition'));
  if (fromHeader) {
    await res.body?.cancel().catch(() => {});
    return fromHeader;
  }
  const fromHtml = filenameFromHtml(await bodyText(res));
  if (fromHtml) return fromHtml;
  const view = await fetchUpstream(
    `https://drive.google.com/file/d/${encodeURIComponent(fileId)}/view`,
    { signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) },
  );
  return filenameFromHtml(await bodyText(view));
}

// One wording for the no-filename verdict, so a cache hit 422s as accurately as a fresh probe.
function unsharedError(url) {
  return new UnsupportedError(
    'drive_not_shared',
    { url },
    `Google Drive file is not publicly shared (or was removed): ${url}. Open it in a browser and download manually.`,
  );
}

/**
 * Resolve what a Drive link is before downloading it, memoized per file id (the unshared throw
 * included). Throws UnsupportedError (→ 422) when Drive serves no name. See docs/BROWSING.md.
 * @param {string} url
 * @param {{ force?: boolean }} [opts] force = ignore the cached verdict and probe fresh.
 * @returns {Promise<{ fileId: string, filename: string, media: 'video'|'audio'|null,
 *                     downloadUrl: string }>} media null = a real file this service can't use.
 */
export async function probeDriveFile(url, { force = false } = {}) {
  const fileId = driveFileId(url);
  if (!fileId)
    throw new UnsupportedError(
      'drive_link_malformed',
      { url },
      `not a Google Drive file link: ${url}`,
    );
  const downloadUrl = driveDownloadUrl(fileId);

  const cached = force ? undefined : getProbe(fileId);
  if (cached) {
    if (cached.reason === 'unshared') throw unsharedError(url);
    return { fileId, filename: cached.filename, media: cached.media, downloadUrl };
  }

  const filename = await fetchDriveFilename(fileId);
  if (!filename) {
    cacheProbe(fileId, null, null, 'unshared');
    throw unsharedError(url);
  }
  const media = classifyFilename(filename);
  cacheProbe(fileId, media, filename);
  return { fileId, filename, media, downloadUrl };
}

/**
 * Moodle `url` module linking to a single Google Drive file; what the file IS only comes out of
 * the download-time probeDriveFile. No browser: Drive serves "anyone with the link" files anonymously.
 */
export class GoogleDriveExtractor extends VideoExtractor {
  /** Recording.strategy this extractor produces — used to route echoed-back recordings. */
  get strategy() {
    return 'google-drive';
  }

  /**
   * Claim a `url` module whose direct external target is a single Drive file (a folder falls to
   * DirectUrlExtractor).
   * @param {import('./VideoExtractor.js').Activity} activity
   * @returns {boolean}
   */
  canHandle(activity) {
    return activity.modType === 'url' && isDriveFileUrl(activity.externalUrl);
  }

  // The filename probe and the download both go to Google Drive.
  reachesMoodle() {
    return false;
  }

  mediaOf() {
    return 'unknown';
  }

  probeKeyOf(recording) {
    return driveFileId(recording.pageUrl);
  }

  /**
   * One directly-downloadable recording — `pageUrl` is the Drive file URL yt-dlp resolves.
   * @param {import('./VideoExtractor.js').Activity} activity
   * @returns {import('./VideoExtractor.js').Recording[]}
   */
  toRecordings(activity) {
    return [
      {
        title: activity.title,
        pageUrl: activity.externalUrl,
        kind: activity.kind,
        strategy: 'google-drive',
        section: activity.sectionName,
        likelyRecording: isRecording(activity.sectionName, activity.title),
      },
    ];
  }

  /**
   * Routed by the probed filename: video → yt-dlp, audio → curl, else 422. `forceCapture` also
   * re-probes. See docs/BROWSING.md.
   * @param {import('./VideoExtractor.js').Recording} recording
   * @param {import('./VideoExtractor.js').ResolveRequest} request
   * @returns {Promise<import('./VideoExtractor.js').Resolved>}
   */
  async resolve(recording, request) {
    const { pageUrl } = recording;
    const { name, forceCapture } = request;
    const { filename, media, downloadUrl } = await probeDriveFile(pageUrl, { force: forceCapture });
    if (!media) {
      const ext = filename.slice(filename.lastIndexOf('.'));
      throw new UnsupportedError(
        'link_not_a_video',
        { source: 'drive', url: pageUrl, ext: extOf(filename) },
        `Google Drive file is a ${ext}, not a video: ${pageUrl}. Open it in a browser and download manually.`,
      );
    }
    // yt-dlp resolves the /file/d/ page itself, so a video cap keeps the page URL; audio is a plain
    // file for curl, `confirm=t` skipping the large-file virus-scan page.
    const { cap, fromCache } = await replayOr(request, media, () => ({
      url: media === 'audio' ? `${downloadUrl}&confirm=t` : pageUrl,
    }));
    const target =
      media === 'audio'
        ? audioTarget({ name, cap, fromCache, filename })
        : toTarget({ name, cap, tool: 'ytdlp', fromCache });
    return { media, targets: [target] };
  }
}
