import { VideoExtractor } from './VideoExtractor.js';
import { replayOr } from '../core/replayCache.js';
import { toTarget } from '../core/targets.js';
import { BadRefError, UnsupportedError, fetchUpstream } from '../lib/errors.js';

// BIU's object store, where its sidebar video block keeps every file as `video_bucket/<filename>.mp4`.
export const BIU_VIDEO_HOST =
  'https://axt1t2yu790u.compat.objectstorage.il-jerusalem-1.oraclecloud.com';

/** The bucket URL of a block entry's `filename` key, or null when it is not a plain object key. */
export function biuVideoUrl(objectKey) {
  if (typeof objectKey !== 'string' || !/^[\w./-]+$/.test(objectKey)) return null;
  if (objectKey.split('/').some((part) => part === '' || part === '.' || part === '..'))
    return null;
  return `${BIU_VIDEO_HOST}/video_bucket/${objectKey}.mp4`;
}

// The block video's bucket object must exist and be a video; a miss is a typed refusal, never a saved file.
async function assertBiuVideo(url) {
  const res = await fetchUpstream(url, { method: 'HEAD', signal: AbortSignal.timeout(15_000) });
  await res.body?.cancel().catch(() => {});
  // A 5xx or 429 is the store failing, not the file missing: it rides as site_unreachable (retryable).
  if (res.status >= 500 || res.status === 429) {
    const err = new TypeError('fetch failed');
    err.host = new URL(url).hostname;
    err.detail = `HTTP ${res.status}`;
    throw err;
  }
  const type = res.headers.get('content-type') ?? '';
  if (res.status !== 200 || !type.toLowerCase().startsWith('video/'))
    throw new UnsupportedError(
      'biu_video_missing',
      { url },
      `${url} is not there or not a video (HTTP ${res.status}, ${type || 'no content-type'})`,
    );
}

/**
 * A video of BIU's sidebar "וידיאו" block (a synthetic `biu-video` activity from the block's list).
 * Public object-store file: resolving and downloading never reach Moodle.
 */
export class BiuVideoExtractor extends VideoExtractor {
  get strategy() {
    return 'biu-video';
  }

  canHandle(activity) {
    return activity.modType === 'biu-video';
  }

  reachesMoodle() {
    return false;
  }

  // `videoId` and `objectKey` are the listing's only facts on the ref; date, length and thumbnail stay off it.
  toRecordings(activity) {
    return [
      {
        title: activity.title,
        kind: activity.kind,
        strategy: 'biu-video',
        section: activity.sectionName,
        courseId: activity.courseId,
        videoId: activity.videoId,
        objectKey: activity.objectKey,
        likelyRecording: true,
      },
    ];
  }

  /**
   * The object-store file, checked with a HEAD there and handed to curl with no headers.
   * See docs/MOODLE.md § The BIU video block.
   * @param {import('./VideoExtractor.js').Recording} recording
   * @param {import('./VideoExtractor.js').ResolveRequest} request
   * @returns {Promise<import('./VideoExtractor.js').Resolved>}
   */
  async resolve(recording, request) {
    const url = biuVideoUrl(recording.objectKey);
    if (!url) throw new BadRefError();
    const { cap, fromCache } = await replayOr(request, 'video', async () => {
      await assertBiuVideo(url);
      return { url, headers: [] };
    });
    const target = toTarget({ name: request.name, cap, tool: 'curl', fromCache });
    return { media: 'video', targets: [target] };
  }
}
