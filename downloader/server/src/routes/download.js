import { Router } from 'express';
import { downloaders, runDownloadJob } from '../downloaders/index.js';
import { audioCurl } from '../downloaders/audio.js';
import { isHlsUrl } from '../hlsPlaylist.js';
import { YTDLP_HOST_RE } from '../downloaders/ytdlp.js';
import { invalidRequest, storedName, validateKind } from '../validate.js';
import { createJob } from '../jobs.js';
import { audioExtOf, ensureCourse } from '../services/database.js';
import { folderSaver, folderTarget } from '../generalFolder.js';

const router = Router();

// Every route here fire-and-forgets past a slow size probe; the job is created synchronously
// first, so the returned jobId is already on /jobs the instant the caller holds it.

/**
 * Start one background download and return its job id (docs/JOBS.md). Shared with
 * `/download-item`, which starts a job per resolved target.
 * @param {object} downloader  a `downloaders` entry
 * @param {object} input  `{url, headers?}` — what the downloader builds its command from
 * @param {{ course: string, lecture: string, kind: string, ref?: string|null,
 *           fromCache?: boolean, reresolve?: (() => Promise<object>)|null }} meta
 *   reresolve refreshes a stale cached cap so the SAME job re-runs; null when there is no ref.
 *   ref, a discovery row's, rides to a material upload as its `source`. `moodle`: the job reads `source: 'moodle'` (a
 *   course-list pick, or a pasted link auto proxies from the Moodle site); `inRun`: a section run owns the job.
 *   `via`: `'extension'` for the extension's routes, else null. `media`: `'assignment'` or `'audio'` for those fetches, else null; a restart keeps it.
 */
export function startJob(
  downloader,
  input,
  {
    course,
    lecture,
    kind,
    media = null,
    ref = null,
    fromCache = false,
    reresolve = null,
    moodle = false,
    via = null,
    inRun = false,
  },
) {
  const launch = () => {
    const jobId = createJob({
      course,
      lecture,
      kind,
      media,
      tool: downloader.tool,
      timingTool: downloader.timingTool,
      ref,
      fromCache,
      source: moodle ? 'moodle' : 'other',
      via,
      inRun,
      restart: launch,
    });
    runDownloadJob(downloader, input, {
      course,
      lecture,
      kind,
      jobId,
      fromCache,
      reresolve,
      source: ref,
    });
    return jobId;
  };
  return launch();
}

// Both names in the spelling the database stores, or null when either can't become one — so a job
// started here is titled and written exactly like disk, same as `/download-item`.
function storedNames(course, lecture) {
  const stored = { course: storedName(course), lecture: storedName(lecture) };
  return stored.course && stored.lecture ? stored : null;
}

// The 400 for a pair that can't both become one on-disk segment, naming the one that failed.
function namesError(course, _lecture) {
  return invalidRequest(
    storedName(course) ? 'lecture' : 'course',
    'course and lecture with a legal character are required',
  );
}

// `dest` picks where the file lands: 'app' (default) the database, 'folder' the general folder.
// Null when valid, else the 400 body.
function destError(dest) {
  if (dest === undefined || dest === 'app' || dest === 'folder') return null;
  return invalidRequest('dest', `invalid dest: ${dest}`);
}

// A general-mode download: no course, no database, the file moved into the persisted folder
// (docs/DOWNLOAD.md). `fileName` in the answer is the stem; the job's turns into the saved name.
function startFolderJob(res, downloader, input, fileName, ext) {
  const target = folderTarget(fileName);
  if (target.body) return res.status(target.status).json(target.body);
  const { folder, stem } = target;
  const launch = () => {
    const jobId = createJob({
      tool: downloader.tool,
      media: ext ? 'audio' : null,
      dest: 'folder',
      folder,
      fileName: stem,
      via: 'extension',
      restart: launch,
    });
    runDownloadJob(downloader, input, {
      jobId,
      save: folderSaver(folder, stem, ext && `.${ext}`),
      label: stem,
    });
    return jobId;
  };
  const jobId = launch();
  res.json({ status: 'Downloading in background...', jobId, folder, fileName: stem });
}

// The extension reads `status`/`target` verbatim, so the public routes keep answering
// with them alongside the job id.
function startAndAnswer(res, downloader, input, { course, lecture, kind, via, media }) {
  const jobId = startJob(downloader, input, { course, lecture, kind, via, media });
  res.json({ status: 'Downloading in background...', target: `${course}/${lecture}`, jobId });
}

// The extension's routes may name a course that doesn't exist yet: create it first, or answer the
// database's refusal (502) instead of starting a job doomed to `course_not_found`.
async function ensureThenStart(res, downloader, input, meta) {
  const failure = await ensureCourse(meta.course);
  if (failure) return res.status(502).json(failure);
  startAndAnswer(res, downloader, input, { ...meta, via: 'extension' });
}

router.post('/download', async (req, res) => {
  const { url, headers, course, lecture, kind = 'lecture', dest, fileName, media } = req.body ?? {};
  if (typeof url !== 'string' || !/^https?:\/\//.test(url)) {
    return res.status(400).json(invalidRequest('url', 'valid url required'));
  }
  const destErr = destError(dest);
  if (destErr) return res.status(400).json(destErr);
  if (media !== undefined && media !== 'audio') {
    return res.status(400).json(invalidRequest('media', `invalid media: ${media}`));
  }
  // An HLS playlist capture (.m3u8, .panobf2) is segmented: yt-dlp replays the headers per segment (docs/DOWNLOAD.md, "HLS").
  const hls = isHlsUrl(url);
  // A captured audio is the lecture's source audio: curl replays the headers into the audio PUT, its ext from the url path.
  const ext = media === 'audio' ? audioExtOf(url) : null;
  if (media === 'audio' && (hls || !ext)) {
    return res
      .status(400)
      .json(invalidRequest('url', 'a source-audio file url (not a playlist) is required'));
  }
  const downloader = ext ? audioCurl(ext) : hls ? downloaders.hls : downloaders.curl;
  if (dest === 'folder') return startFolderJob(res, downloader, { url, headers }, fileName, ext);
  const names = storedNames(course, lecture);
  if (!names) {
    return res.status(400).json(namesError(course, lecture));
  }
  const kindErr = validateKind(kind);
  if (kindErr) return res.status(400).json(kindErr);

  await ensureThenStart(
    res,
    downloader,
    { url, headers },
    { ...names, kind, media: ext ? 'audio' : null },
  );
});

router.post('/download-youtube', async (req, res) => {
  const { url, course, lecture, kind = 'lecture', dest, fileName } = req.body ?? {};
  let host = '';
  try {
    host = new URL(url).hostname;
  } catch {}
  if (!host || !YTDLP_HOST_RE.test(host)) {
    return res
      .status(400)
      .json(invalidRequest('url', 'valid youtube or google drive url required'));
  }
  const destErr = destError(dest);
  if (destErr) return res.status(400).json(destErr);
  if (dest === 'folder') return startFolderJob(res, downloaders.ytdlp, { url }, fileName);
  const names = storedNames(course, lecture);
  if (!names) {
    return res.status(400).json(namesError(course, lecture));
  }
  const kindErr = validateKind(kind);
  if (kindErr) return res.status(400).json(kindErr);

  await ensureThenStart(res, downloaders.ytdlp, { url }, { ...names, kind });
});

export default router;
