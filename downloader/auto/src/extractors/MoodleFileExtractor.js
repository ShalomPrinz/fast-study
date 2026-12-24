import { VideoExtractor } from './VideoExtractor.js';
import { replayOr } from '../core/replayCache.js';
import { toTarget } from '../core/targets.js';
import { UnsupportedError } from '../lib/errors.js';
import { proxyCap } from '../moodle/files.js';
import { assertPluginfileReadable, pluginfileUrl } from '../moodle/wsClient.js';
import { audioExt, materialTypeRefusal, withAudioExt } from '../lib/fileMedia.js';

/**
 * Moodle `resource` module file — a source-audio file (lands as the lecture's audio), any other type but video
 * that lands as one of its materials — or an `assign` activity's file (any type, audio and video included),
 * which lands under the assignment. No capture phase: the WS token makes `fileurl` a plain URL `server/` fetches.
 */
export class MoodleFileExtractor extends VideoExtractor {
  /** Recording.strategy this extractor produces — used to route echoed-back recordings. */
  get strategy() {
    return 'moodle-file';
  }

  /**
   * Claim every assignment file, every source-audio resource, and every other resource except video (too large for a
   * material) and HTML (indistinguishable from a block page at preflight). An unlisted audio type is a refused material.
   * @param {import('./VideoExtractor.js').Activity} activity
   * @returns {boolean}
   */
  canHandle(activity) {
    if (activity.modType === 'assign') return Boolean(activity.assignment); // a bare assign module has no file
    if (activity.modType !== 'resource') return false;
    const mime = String(activity.mimetype ?? '').toLowerCase();
    if (audioExt(activity.mimetype, activity.filename)) return true;
    return !(mime.startsWith('video/') || mime === 'text/html');
  }

  // A course file: the preflight and every byte come from Moodle.
  reachesMoodle() {
    return true;
  }

  // An assignment file, a lecture's source audio, else a material.
  mediaOf(recording) {
    if (recording.assignment) return 'assignment';
    return recording.audio ? 'audio' : 'material';
  }

  // A material whose type the database would refuse. Assignment and audio files take another route
  // and are not gated.
  refusalOf(recording) {
    if (this.mediaOf(recording) !== 'material') return null;
    return materialTypeRefusal(recording.filename, recording.mimetype);
  }

  /**
   * One downloadable file. `fileurl` rides along in the ref so /resolve rebuilds the
   * tokened URL from the ref alone, with no course re-listing.
   * @param {import('./VideoExtractor.js').Activity} activity
   * @returns {import('./VideoExtractor.js').Recording[]}
   */
  toRecordings(activity) {
    // A resource that is source audio: the `audio` flag routes it, and the filename always carries the extension.
    const ext =
      activity.modType === 'resource' ? audioExt(activity.mimetype, activity.filename) : null;
    return [
      {
        title: activity.title,
        fileurl: activity.fileurl,
        filename: ext ? withAudioExt(activity.filename, ext) : activity.filename,
        kind: activity.kind,
        strategy: 'moodle-file',
        section: activity.sectionName,
        // Only an assignment or audio file: a material's ref stays byte-identical (docs/BROWSING.md).
        ...(activity.assignment ? { assignment: activity.assignment } : {}),
        ...(ext ? { audio: true } : {}),
      },
    ];
  }

  /**
   * Preflight the file with the WS token, then hand server/ a path on auto that streams it
   * (`GET /moodle/file/:id`), never the tokened URL. See docs/GATE.md.
   * @param {import('./VideoExtractor.js').Recording} recording
   * @param {import('./VideoExtractor.js').ResolveRequest} request
   * @returns {Promise<import('./VideoExtractor.js').Resolved|null>}
   */
  async resolve(recording, request) {
    const refusal = this.refusalOf(recording);
    if (refusal)
      throw new UnsupportedError(
        refusal.code,
        refusal.params,
        `${refusal.params.file}: type not supported`,
      );
    const { name, signal, withMoodle } = request;
    const { fileurl, filename } = recording;
    const media = this.mediaOf(recording);
    return withMoodle(fileurl, async ({ token }) => {
      // Several files share one lecture/assignment name, so the fileurl tells them apart in the cache.
      const key = { ...request, name: `${name}\u001f${fileurl}` };
      const { cap, fromCache } = await replayOr(key, media, async () => {
        const size = await assertPluginfileReadable(pluginfileUrl(fileurl, token.wstoken), signal);
        return proxyCap({ fileurl, size });
      });
      const target = toTarget({ name, cap, tool: 'fetch', fromCache });
      // The original name rides to server/, which hands it to the database for the disk extension.
      return { media, targets: [filename ? { ...target, filename } : target] };
    });
  }
}
