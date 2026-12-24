/**
 * One module from the Moodle WS course contents. `externalUrl` is the off-site target of
 * a `url` module (from contents[].fileurl) — the direct link a youtube playlist expands.
 * `fileurl`/`filename`/`mimetype` describe ONE file of a `resource` module (which can hold
 * several, hence one activity per file).
 * `courseId` is the listed course's id, which a videostream resolve needs.
 * @typedef {{ title: string, modType: string, viewUrl: string, externalUrl?: string,
 *             fileurl?: string, filename?: string, mimetype?: string, assignment?: string,
 *             sectionName: string, courseId?: string, kind: 'lecture'|'recitation' }} Activity
 *
 * A listed recording — cheap metadata + which download strategy resolves it.
 * `section` is the Moodle course section heading (display metadata for grouping; '' when unnamed).
 * `likelyRecording` is the keyword hint (see `isRecording`); only a `url` module carries it, and
 * only the frontend's grouping reads it — nothing gates on it.
 * Every strategy but `moodle-file` carries a `pageUrl`; `moodle-file` carries the Moodle
 * `fileurl` the tokened download URL is built from instead. A `videostream` row carries its
 * `courseId`, absent on a row listed by an older build.
 * @typedef {{ title: string, pageUrl?: string, fileurl?: string, filename?: string, assignment?: string,
 *             courseId?: string, kind: 'lecture'|'recitation',
 *             strategy: 'videostream'|'youtube-playlist'|'zoom'|'google-drive'|'moodle-file'|'direct-url'|'biu-video',
 *             section: string, likelyRecording?: boolean, videoId?: string, objectKey?: string }} Recording
 *
 * One `/resolve` of a row: the target it lands as, and what the route lends its source. `ref` is the
 * row's own ref, the replay cache's owner check; `only` = act on this one named target; `forceCapture`
 * = bypass the replay and probe caches; `signal` aborts when the caller hangs up.
 * `withMoodle(url, run)` calls `run({ site, token })` with the login of the configured site, which `url`
 * must live under; when the login or the call fails it answers the request itself and returns null.
 * @typedef {{ course: string, name: string, kind: 'lecture'|'recitation', ref: string|null,
 *             only?: boolean, forceCapture?: boolean, signal?: AbortSignal,
 *             withMoodle: <T>(url: string, run: (moodle: { site: string, token: { wstoken: string,
 *               userid: number } }) => Promise<T>) => Promise<T|null> }} ResolveRequest
 *
 * What a row resolved to: the file that lands and the targets (core/targets.js) server/ downloads.
 * @typedef {{ media: 'video'|'audio'|'material'|'assignment', targets: object[],
 *             captchaSolved?: true }} Resolved
 *
 * A browser capture resolved for download — url = the sniffed .mp4, headers = its request's
 * headers in server/'s curl shape.
 * @typedef {{ title: string, url: string, headers?: Array<{name: string, value: string}>,
 *             kind: string }} VideoCapture
 */

/**
 * Per-activity extraction strategy, named by the mechanism it handles and selected by
 * `canHandle` (first match in core/registry.js), not by university or course page.
 */
export class VideoExtractor {
  /**
   * Does this strategy handle this activity? Keys off the Moodle module type (and, for a
   * `url` module, its external target). Sync + cheap, no network.
   * @param {Activity} _activity
   * @returns {boolean}
   */
  canHandle(_activity) {
    throw new Error('not implemented');
  }

  /**
   * Turn one handled activity into its listed recording(s). Cheap — no navigation
   * (a YouTube playlist is listed as ONE unexpanded entry; it expands at download).
   * @param {Activity} _activity
   * @returns {Recording[]}
   */
  toRecordings(_activity) {
    throw new Error('not implemented');
  }

  /**
   * Does acting on this recording — expanding, resolving, downloading it — reach the Moodle site?
   * Every extractor must answer: the frontend gates exactly these rows on the Moodle lock
   * (docs/GATE.md). Advisory only; the outbound gate still enforces. Sync, no network.
   * @param {Recording} _recording
   * @returns {boolean}
   */
  reachesMoodle(_recording) {
    throw new Error(`${this.constructor.name} does not say whether it reaches Moodle`);
  }

  /**
   * Which file a row lands as, told from the row alone; 'unknown' when only a download-time probe can say.
   * @param {Recording} _recording
   * @returns {'video'|'audio'|'material'|'assignment'|'unknown'}
   */
  mediaOf(_recording) {
    return 'video';
  }

  /**
   * The probe-cache key this source probes a row under, or null for one that never probes.
   * @param {Recording} _recording
   * @returns {string|null}
   */
  probeKeyOf(_recording) {
    return null;
  }

  /**
   * Why a listed row can never be downloaded, or null; the row stays listed and says so.
   * @param {Recording} _recording
   * @returns {{ code: string, params: object }|null}
   */
  refusalOf(_recording) {
    return null;
  }

  /**
   * Does this row stand for several, listed by `/list/expand`?
   * @param {Recording} _recording
   * @returns {boolean}
   */
  isExpandable(_recording) {
    return false;
  }

  /**
   * Turn one echoed-back row into download targets, or throw the typed refusal the route answers with.
   * null = `withMoodle` already answered. See docs/BROWSING.md § Resolving a row.
   * @param {Recording} _recording
   * @param {ResolveRequest} _request
   * @returns {Promise<Resolved|null>}
   */
  async resolve(_recording, _request) {
    throw new Error('not implemented');
  }

  /**
   * DOWNLOAD PHASE template method (do NOT override; subclasses implement `_captureVideo`):
   * resolve one Recording to a downloadable video, then ALWAYS stop leftover playback.
   * @param {import('playwright-core').Page} page
   * @param {Recording} rec
   * @param {object} [opts]  strategy-specific options (e.g. zoom's `{ passcode }`); others ignore it
   * @returns {Promise<VideoCapture|VideoCapture[]>}
   */
  async captureVideo(page, rec, opts) {
    try {
      return await this._captureVideo(page, rec, opts);
    } finally {
      await this.stopPlayback(page);
    }
  }

  /**
   * Capture one Recording's video on a live page; only a source that needs a browser has one.
   * @param {import('playwright-core').Page} _page
   * @param {Recording} _rec
   * @returns {Promise<VideoCapture|VideoCapture[]>}
   */
  async _captureVideo(_page, _rec) {
    throw new Error('not implemented');
  }

  // Pause every <video> after capture, else a recording keeps streaming in the
  // background on the long-lived session page (best-effort; a detached page is fine).
  async stopPlayback(page) {
    await page
      .evaluate(() => {
        for (const v of document.querySelectorAll('video')) {
          try {
            v.pause();
          } catch {}
        }
      })
      .catch(() => {});
  }
}
