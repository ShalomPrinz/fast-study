import { VideoExtractor } from './VideoExtractor.js';
import { replayOr } from '../core/replayCache.js';
import { toTarget } from '../core/targets.js';
import { BadRefError, CodedError, UnsupportedError } from '../lib/errors.js';
import { proxyCap } from '../moodle/files.js';
import { onMoodleHost } from '../moodle/site.js';
import {
  WsError,
  getCourseModule,
  getSiteInfo,
  getVideostreamContent,
} from '../moodle/wsClient.js';

// The first `<source … type="video/mp4">` of the handler's templates, `&amp;` decoded, or null;
// `types` collects every source type seen, for the refusal's prose.
function mp4Source(content, types) {
  for (const { html } of content?.templates ?? []) {
    for (const [tag] of String(html ?? '').matchAll(/<source\b[^>]*>/gi)) {
      const type = /\btype="([^"]*)"/i.exec(tag)?.[1] ?? '';
      const src = /\bsrc="([^"]*)"/i.exec(tag)?.[1];
      types.push(type || '(none)');
      if (type.toLowerCase() !== 'video/mp4' || !src) continue;
      const url = src.replaceAll('&amp;', '&');
      try {
        const u = new URL(url);
        if (u.protocol === 'https:' && u.pathname.toLowerCase().endsWith('.mp4')) return url;
      } catch {}
    }
  }
  return null;
}

// Moodle answers both an expired token and a function outside the token's service with
// `accessexception`, so site info decides: a live token lacking the function is the site's refusal.
async function refusedVideostream(err, site, wstoken) {
  if (!(err instanceof WsError) || err.errorcode !== 'accessexception') throw err;
  const info = await getSiteInfo(site, wstoken);
  if ((info?.functions ?? []).some((f) => f.name === 'tool_mobile_get_content')) throw err;
  throw new UnsupportedError(
    'moodle_site_unsupported',
    { site, reason: 'videostream_unavailable' },
    `${site} cannot resolve videostream: its token service lacks tool_mobile_get_content`,
  );
}

/**
 * Moodle `videostream` plugin module: an in-site recorded lecture behind its own view.php page.
 * Listing is metadata-only; resolving reads the .mp4 from the plugin's Moodle-app handler, so this
 * extractor never captures.
 */
export class VideostreamExtractor extends VideoExtractor {
  /** Recording.strategy this extractor produces — used to route echoed-back recordings. */
  get strategy() {
    return 'videostream';
  }

  /**
   * @param {import('./VideoExtractor.js').Activity} activity
   * @returns {boolean}
   */
  canHandle(activity) {
    return activity.modType === 'videostream';
  }

  // The resolve is a WS call to Moodle.
  reachesMoodle() {
    return true;
  }

  /**
   * @param {import('./VideoExtractor.js').Activity} activity
   * @returns {import('./VideoExtractor.js').Recording[]}
   */
  toRecordings(activity) {
    return [
      {
        title: activity.title,
        pageUrl: activity.viewUrl,
        kind: activity.kind,
        strategy: 'videostream',
        section: activity.sectionName,
        courseId: activity.courseId,
      },
    ];
  }

  /**
   * The module's .mp4, read from the page mod_videostream's Moodle-app handler renders (one gated WS
   * call, plus one for a row listed with no `courseId`). See docs/MOODLE.md § Videostream.
   * @param {import('./VideoExtractor.js').Recording} recording
   * @param {import('./VideoExtractor.js').ResolveRequest} request
   * @returns {Promise<import('./VideoExtractor.js').Resolved|null>}
   */
  async resolve(recording, request) {
    const { pageUrl } = recording;
    if (!pageUrl) throw new BadRefError();
    return request.withMoodle(pageUrl, async ({ site, token }) => {
      const { cap, fromCache } = await replayOr(request, 'video', async () => {
        const cmid = new URL(pageUrl).searchParams.get('id');
        const courseid =
          recording.courseId ?? (await getCourseModule(site, token.wstoken, cmid)).cm?.course;
        const content = await getVideostreamContent(site, token.wstoken, {
          courseid,
          cmid,
          userid: token.userid,
        }).catch((err) => refusedVideostream(err, site, token.wstoken));
        const types = [];
        const url = mp4Source(content, types);
        if (!url)
          throw new CodedError(
            'videostream_no_mp4',
            { url: pageUrl },
            `${pageUrl} has no MP4 source (found: ${types.join(', ') || 'none'})`,
          );
        // An off-site .mp4 is a public file; a site that hosts it itself gets it streamed through
        // auto, under the gate (docs/GATE.md).
        return onMoodleHost(url) ? proxyCap({ url }) : { url, headers: [] };
      });
      const target = toTarget({ name: request.name, cap, tool: 'curl', fromCache });
      return { media: 'video', targets: [target] };
    });
  }
}
