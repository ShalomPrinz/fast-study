import { VideoExtractor } from './VideoExtractor.js';
import { isRecording } from '../discovery/moodleCourse.js';
import { getProbe } from '../core/probeCache.js';
import { replayOr } from '../core/replayCache.js';
import { audioTarget, toTarget } from '../core/targets.js';
import { CodedError, UnsupportedError } from '../lib/errors.js';
import { extOf } from '../lib/fileMedia.js';
import { probeKeyForUrl, probeUrl } from '../lib/probeUrl.js';
import { proxyCap } from '../moodle/files.js';
import { onMoodleHost } from '../moodle/site.js';

/**
 * Is this an absolute http(s) target? Anything else (mailto:, a relative fragment,
 * an unparseable string) is not something the probe could ever fetch.
 * @param {string|undefined} url
 * @returns {boolean}
 */
export function isHttpUrl(url) {
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

// `probeUrl`'s verdict on a link, or its coded refusal when the link is no file → { media, size,
// finalUrl }. Shared by a listed link and a pasted one, so both refuse with the same codes.
export async function probeLink(url, force) {
  const { media, filename, certain, reason, size, finalUrl } = await probeUrl(url, { force });
  if (media) return { media, filename, size, finalUrl };
  if (!certain)
    throw new CodedError(
      'link_probe_inconclusive',
      { url },
      `couldn't read what ${url} is — the host didn't answer usefully`,
    );
  if (reason === 'missing')
    throw new UnsupportedError(
      'link_dead',
      { url },
      `${url} no longer exists — the host says the link is dead. Check the course page for a new one.`,
    );
  throw notAVideo(url, filename);
}

// `link_not_a_video` for a link whose file (or page) isn't a video. A CDN path can name the file
// without an extension ('…/asset'), so slice only on a real dot.
export function notAVideo(url, filename) {
  const ext = extOf(filename);
  const what = ext ? `a ${ext} file, not a video` : 'a web page, not a file';
  return new UnsupportedError(
    'link_not_a_video',
    { source: 'link', url, ext },
    `${url} is ${what}. Open it in a browser and download manually.`,
  );
}

/**
 * The catch-all for a Moodle `url` module: any off-site http(s) link no host-specific extractor
 * claimed, listed as Unknown until the download-time `probeUrl` decides. Registered LAST.
 */
export class DirectUrlExtractor extends VideoExtractor {
  /** Recording.strategy this extractor produces — used to route echoed-back recordings. */
  get strategy() {
    return 'direct-url';
  }

  /**
   * Claim any `url` module with a fetchable http(s) target. The registry's first-match-wins
   * order is the whole "no earlier extractor wanted it" check — this one is last.
   * @param {import('./VideoExtractor.js').Activity} activity
   * @returns {boolean}
   */
  canHandle(activity) {
    return activity.modType === 'url' && isHttpUrl(activity.externalUrl);
  }

  // Only a link on the Moodle host, or one the probe saw redirect there, is Moodle traffic. Before
  // any probe an off-site link that redirects to Moodle reads false — the gate still catches it.
  reachesMoodle(recording) {
    const finalUrl = getProbe(this.probeKeyOf(recording))?.finalUrl;
    return onMoodleHost(recording.pageUrl) || Boolean(finalUrl && onMoodleHost(finalUrl));
  }

  mediaOf() {
    return 'unknown';
  }

  probeKeyOf(recording) {
    return probeKeyForUrl(recording.pageUrl);
  }

  /**
   * One row of unknown type — `pageUrl` is the direct external target the probe reads.
   * @param {import('./VideoExtractor.js').Activity} activity
   * @returns {import('./VideoExtractor.js').Recording[]}
   */
  toRecordings(activity) {
    return [
      {
        title: activity.title,
        pageUrl: activity.externalUrl,
        kind: activity.kind,
        strategy: 'direct-url',
        section: activity.sectionName,
        likelyRecording: isRecording(activity.sectionName, activity.title),
      },
    ];
  }

  /**
   * Routed by `probeLink`. An uncertain verdict is a plain CodedError (500, row stays clickable),
   * never a 422. See docs/BROWSING.md.
   * @param {import('./VideoExtractor.js').Recording} recording
   * @param {import('./VideoExtractor.js').ResolveRequest} request
   * @returns {Promise<import('./VideoExtractor.js').Resolved>}
   */
  async resolve(recording, request) {
    const url = recording.pageUrl;
    const { name, forceCapture } = request;
    const { media, filename, size, finalUrl } = await probeLink(url, forceCapture);
    const { cap, fromCache } = await replayOr(request, media, () => {
      // A file on the Moodle host, or one a redirect lands there, is Moodle traffic: auto streams it
      // (docs/GATE.md), following the same redirects under the lock.
      const moodle = onMoodleHost(url) || (finalUrl && onMoodleHost(finalUrl));
      return moodle ? proxyCap({ url, size }) : { url };
    });
    if (media === 'audio')
      return { media, targets: [audioTarget({ name, cap, fromCache, filename })] };
    // A proxied video is one plain file on auto, which curl fetches; yt-dlp has no use for it.
    const tool = cap.proxied ? 'curl' : 'ytdlp';
    return { media, targets: [toTarget({ name, cap, tool, fromCache })] };
  }
}
