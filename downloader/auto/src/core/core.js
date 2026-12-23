import { resolveExtractor } from './registry.js';
import { audioTarget, toTarget } from './targets.js';
import { parseZoomSummaries } from '../discovery/zoomSection.js';
import { classifyKind } from '../discovery/moodleCourse.js';
import { PASTED_PROBE_TIMEOUT_MS, pathFilename, probeUrl } from '../lib/probeUrl.js';
import { classifyFilename } from '../lib/fileMedia.js';
import { stripTags } from '../lib/html.js';
import { proxyCap } from '../moodle/files.js';
import { onMoodleHost } from '../moodle/site.js';
import { biuVideoUrl } from '../extractors/BiuVideoExtractor.js';
import { notAVideo, probeLink } from '../extractors/DirectUrlExtractor.js';

// Moodle unix seconds → ms, or undefined when Moodle gave no (or a zero) time.
const toMs = (sec) => (Number(sec) > 0 ? Number(sec) * 1000 : undefined);

// Flatten the WS section tree into activities: one per module, except a `resource`, which yields
// one per file. Names arrive as HTML and are flattened first. See docs/BROWSING.md.
function mapModules(sections, courseId) {
  const activities = [];
  for (const section of sections ?? []) {
    const sectionName = stripTags(section.name || '');
    for (const module of section.modules ?? []) {
      const title = stripTags(module.name || '');
      const fallbackMs = toMs(module.contentsinfo?.lastmodified);
      const base = { modType: module.modname, viewUrl: module.url, sectionName, courseId };
      if (module.modname === 'resource') {
        const files = (module.contents ?? []).filter((c) => c.type === 'file');
        for (const file of files) {
          // Only a multi-file resource needs the filename to tell its rows apart; a
          // single-file one would just read "1-Git — 1-Git.pdf".
          const fileTitle = files.length > 1 ? `${title} — ${file.filename}` : title;
          activities.push({
            ...base,
            title: fileTitle,
            fileurl: file.fileurl,
            filename: file.filename,
            mimetype: file.mimetype,
            kind: classifyKind(sectionName, fileTitle),
            modifiedAt: toMs(file.timemodified) ?? fallbackMs,
          });
        }
        continue;
      }
      activities.push({
        ...base,
        title,
        externalUrl: module.contents?.[0]?.fileurl,
        kind: classifyKind(sectionName, title),
        modifiedAt: toMs(module.contents?.[0]?.timemodified) ?? fallbackMs,
      });
    }
  }
  return activities;
}

// The `section` every block video is listed under: a stable English sentinel the frontend translates
// into its own group; auto authors no wording.
const BLOCK_VIDEO_SECTION = 'Sidebar';

// One activity per video of BIU's sidebar block; an entry without a usable `filename` is skipped.
function mapBlockVideos(entries, courseId) {
  const activities = [];
  for (const entry of entries ?? []) {
    if (!entry || !biuVideoUrl(entry.filename)) continue;
    const title = stripTags(String(entry.name ?? '')) || String(entry.id ?? '');
    activities.push({
      modType: 'biu-video',
      title,
      videoId: String(entry.id ?? ''),
      objectKey: entry.filename,
      sectionName: BLOCK_VIDEO_SECTION,
      courseId,
      kind: classifyKind(BLOCK_VIDEO_SECTION, title),
      modifiedAt: toMs(entry.timecreated),
    });
  }
  return activities;
}

// One activity per assignment file (`introattachments` + `introfiles`, any mimetype, deduped by
// fileurl). `cmid` joins the contents' module `id` for the section; no match → '' (hidden module).
function mapAssignments(sections, assignmentsAnswer, courseId) {
  const sectionOf = new Map();
  for (const section of sections ?? []) {
    for (const module of section.modules ?? [])
      sectionOf.set(String(module.id), stripTags(section.name || ''));
  }
  const activities = [];
  for (const course of assignmentsAnswer?.courses ?? []) {
    for (const assign of course.assignments ?? []) {
      const assignment = stripTags(assign.name || '');
      const sectionName = sectionOf.get(String(assign.cmid)) ?? '';
      const seen = new Set();
      for (const file of [...(assign.introattachments ?? []), ...(assign.introfiles ?? [])]) {
        if (!file.fileurl || seen.has(file.fileurl)) continue;
        seen.add(file.fileurl);
        activities.push({
          modType: 'assign',
          title: `${assignment} — ${file.filename}`,
          assignment,
          fileurl: file.fileurl,
          filename: file.filename,
          mimetype: file.mimetype,
          sectionName,
          courseId,
          kind: 'lecture', // not meaningful for an assignment file
        });
      }
    }
  }
  return activities;
}

// Each audio row moves to the end of its section's rows (else stays after its original predecessor), so a
// lecture's video is listed first and the user skips the audio. Nothing is hidden or paired.
function audioAfterVideo(recordings) {
  const out = recordings.filter((r) => !r.audio);
  recordings.forEach((r, i) => {
    if (!r.audio) return;
    let at = out.findLastIndex((o) => o.section === r.section);
    if (at < 0) at = i > 0 ? out.indexOf(recordings[i - 1]) : -1;
    out.splice(at + 1, 0, r);
  });
  return out;
}

/**
 * LISTING PATH: enumerate a course's recordings from the stateless WS contents — no
 * browser needed. Merges module cards with zoom-share links parsed out of each
 * section summary, then routes each activity to its extractor. See docs/BROWSING.md.
 * @param {Array<{ name?: string, summary?: string, modules?: object[] }>} sections
 *   core_course_get_contents result
 * @param {string} [courseId]  the listed course, carried on a videostream row for its resolve
 * @param {object} [assignmentsAnswer]  mod_assign_get_assignments result, absent when the site refuses it
 * @param {object[]} [blockVideos]  the BIU video block's list entries, absent on a site without it
 * @returns {import('../extractors/VideoExtractor.js').Recording[]}
 */
export function listRecordings(sections, courseId, assignmentsAnswer, blockVideos) {
  const activities = [
    ...mapModules(sections, courseId),
    ...parseZoomSummaries(sections),
    ...mapAssignments(sections, assignmentsAnswer, courseId),
    ...mapBlockVideos(blockVideos, courseId),
  ];
  const recordings = [];
  for (const activity of activities) {
    const extractor = resolveExtractor(activity);
    if (!extractor) continue; // video, audio or HTML resource / non-http url target / unknown modType → skip
    for (const recording of extractor.toRecordings(activity)) {
      // Non-enumerable so it stays out of the ref (JSON.stringify), which must be stable across lists.
      if (activity.modifiedAt) {
        Object.defineProperty(recording, 'modifiedAt', { value: activity.modifiedAt });
      }
      recordings.push(recording);
    }
  }
  return audioAfterVideo(recordings);
}

/**
 * core_enrol_get_users_courses → the picker's rows, sorted by name. `name` is `fullname`, never
 * `displayname`, which some sites prefix with the code; `code` is `shortname`. `past`: hidden from
 * the user, or its end date has gone by — the picker sets those apart rather than dropping them.
 * @returns {Array<{ id: number, name: string, code: string|null, url: string, past: boolean }>}
 */
export function toCourses(courses, site, now = Date.now()) {
  return (courses ?? [])
    .map((c) => ({
      id: c.id,
      name: stripTags(c.fullname || ''),
      code: String(c.shortname ?? '').trim() || null,
      url: `${site}/course/view.php?id=${c.id}`,
      past: !!c.hidden || c.visible === 0 || (c.enddate > 0 && c.enddate * 1000 < now),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
]);
const isYoutube = (url) => YOUTUBE_HOSTS.has(new URL(url).hostname.toLowerCase());
const parsable = (url) => URL.canParse(url);

// A manual-form link → one target. On the Moodle host a fresh probe and a proxied curl target; off it
// the URL's own extension decides with no network call (audio → curl, video → yt-dlp), and only an
// extension-less non-YouTube link (an unparsable one is never probed) is probed, briefly, to spot audio — any other answer is yt-dlp as before.
// → { media, targets }. Never the replay cache — nothing stable keys it (GATE.md).
export async function resolvePastedLink({ url, name }) {
  const onSite = onMoodleHost(url);
  let probed;
  if (onSite) probed = await probeLink(url, true);
  else {
    const filename = pathFilename(url);
    const byExt = classifyFilename(filename);
    probed =
      byExt === 'audio'
        ? { media: 'audio', filename }
        : byExt === 'video'
          ? { media: 'video' }
          : !parsable(url) || isYoutube(url)
            ? {}
            : await probeUrl(url, { force: true, timeoutMs: PASTED_PROBE_TIMEOUT_MS });
  }
  const { media, filename, size, finalUrl } = probed;
  if (media === 'audio') {
    const moodle = onSite || (finalUrl && onMoodleHost(finalUrl));
    const cap = moodle ? proxyCap({ url, size }) : { url };
    return { media: 'audio', targets: [audioTarget({ name, cap, fromCache: false, filename })] };
  }
  if (!onSite)
    return {
      media: 'video',
      targets: [toTarget({ name, cap: { url }, tool: 'ytdlp', fromCache: false })],
    };
  if (media !== 'video') throw notAVideo(url, filename);
  return {
    media: 'video',
    targets: [toTarget({ name, cap: proxyCap({ url, size }), tool: 'curl', fromCache: false })],
  };
}
