import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { VideoExtractor } from './VideoExtractor.js';
import { isRecording } from '../discovery/moodleCourse.js';
import { replayOr } from '../core/replayCache.js';
import { toTarget } from '../core/targets.js';
import { CodedError, UnsupportedError, strategyUnsupported } from '../lib/errors.js';
import { statePath } from '@faststudy/runtime';
import { NO_WINDOW, toolPath } from '@faststudy/tools';

const execFileAsync = promisify(execFile);

// yt-dlp's cache must be writable — it writes youtube-sigfuncs/<id>.json there — so it points at
// the per-user state root rather than the default under a possibly read-only installed home.
const CACHE_DIR_FLAGS = ['--cache-dir', statePath('ytdlp-cache')];

// Hosts we accept as a YouTube redirect target. Anything else is unsupported for now.
const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be']);

// hostname of a URL, or null if it isn't a parseable absolute URL (e.g. about:blank
// before any commit) — lets the goto-catch guard probe page.url() without throwing.
function safeHost(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

// User-facing "this source can't be expanded" — names the host so the frontend can
// tell the user exactly what redirected off-YouTube.
function unsupported(host) {
  return new UnsupportedError(
    'expand_unsupported_host',
    { host },
    `Unsupported recording source (${host}). Only YouTube playlists can be expanded.`,
  );
}

/**
 * Moodle `url` module whose external target is a YouTube host. Lists as one unexpanded row;
 * `/list/expand` flat-lists it with yt-dlp. See docs/BROWSING.md.
 */
export class YoutubePlaylistExtractor extends VideoExtractor {
  /** Recording.strategy this extractor produces — used to route echoed-back recordings. */
  get strategy() {
    return 'youtube-playlist';
  }

  /**
   * Claim a `url` module whose direct external target is a YouTube host; an unparseable target
   * is not claimed. Whether it looks like a lecture is only the `likelyRecording` hint.
   * @param {import('./VideoExtractor.js').Activity} activity
   * @returns {boolean}
   */
  canHandle(activity) {
    return activity.modType === 'url' && YOUTUBE_HOSTS.has(safeHost(activity.externalUrl));
  }

  // YouTube, through yt-dlp, for the playlist and every expanded child alike.
  reachesMoodle() {
    return false;
  }

  // An expanded entry carries its own `url`; the playlist itself has only a `pageUrl`.
  isExpandable(recording) {
    return !recording.url;
  }

  /**
   * List as ONE unexpanded entry — the playlist expands at download time. `pageUrl` is
   * the direct external target (contents[].fileurl), so expand runs yt-dlp straight on it.
   * @param {import('./VideoExtractor.js').Activity} activity
   * @returns {import('./VideoExtractor.js').Recording[]}
   */
  toRecordings(activity) {
    return [
      {
        title: activity.title,
        pageUrl: activity.externalUrl,
        kind: activity.kind,
        strategy: 'youtube-playlist',
        section: activity.sectionName,
        likelyRecording: isRecording(activity.sectionName, activity.title),
      },
    ];
  }

  /**
   * Flat-list a YouTube playlist with yt-dlp, straight on the direct external URL from
   * the ref — no browser, no page navigation. Backs the HTTP /list/expand endpoint.
   * @param {import('./VideoExtractor.js').Recording} rec  rec.pageUrl = the external target
   * @returns {Promise<{ title: string, url: string }[]>}
   */
  async listEntries(rec) {
    const finalUrl = rec.pageUrl;
    // Fallback host guard: canHandle already keeps non-YouTube targets off the list, but
    // an echoed ref can still arrive here — reject non-YouTube (or unparseable) targets.
    const host = safeHost(finalUrl);
    if (!host || !YOUTUBE_HOSTS.has(host)) throw unsupported(host || finalUrl);

    // Flat-list the playlist (title<TAB>url per entry). argv array — never a shell
    // string — so titles with metacharacters can't inject.
    let stdout;
    try {
      ({ stdout } = await execFileAsync(
        toolPath('yt-dlp'),
        ['--flat-playlist', ...CACHE_DIR_FLAGS, '--print', '%(title)s\t%(url)s', finalUrl],
        { ...NO_WINDOW },
      ));
    } catch (err) {
      const detail =
        err.code === 'ENOENT'
          ? `yt-dlp not found at ${toolPath('yt-dlp')}`
          : err.stderr || err.message;
      throw new CodedError(
        'playlist_list_failed',
        { detail },
        `yt-dlp failed to list playlist: ${detail}`,
      );
    }

    const entries = stdout
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [title, url] = line.split('\t');
        return { title, url };
      })
      .filter((e) => e.url);
    if (!entries.length)
      throw new CodedError(
        'playlist_empty',
        { url: finalUrl },
        `no playlist entries found at ${finalUrl}`,
      );
    return entries;
  }

  /**
   * One expanded entry, handed to yt-dlp by its own `url`; the playlist itself is refused.
   * @param {import('./VideoExtractor.js').Recording} recording
   * @param {import('./VideoExtractor.js').ResolveRequest} request
   * @returns {Promise<import('./VideoExtractor.js').Resolved>}
   */
  async resolve(recording, request) {
    if (this.isExpandable(recording)) throw strategyUnsupported(recording);
    const { cap, fromCache } = await replayOr(request, 'video', () => ({ url: recording.url }));
    const target = toTarget({ name: request.name, cap, tool: 'ytdlp', fromCache });
    return { media: 'video', targets: [target] };
  }
}
