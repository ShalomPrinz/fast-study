// What each source contributes to the wire: its listed Item's fields, and what POST /resolve answers
// for it (status, whole body, result log line). Per-source suites hold each probe's edge cases.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import { statePath } from '@faststudy/runtime';
import { writeTokenFile } from '../src/auth/tokenStore.js';
import { siteAuth } from '../src/core/registry.js';
import { setCurrentSite } from '../src/moodle/site.js';
import { configureSessions } from '../src/browser/browserSession.js';
import { ZoomExtractor } from '../src/extractors/ZoomExtractor.js';
import { handleResolve, toItem } from '../src/http/server.js';
import { cacheProbe } from '../src/core/probeCache.js';
import { PasscodeError } from '../src/lib/errors.js';
import * as passcodes from '../src/lib/passcodes.js';
import { encodeRef } from '../src/lib/ref.js';
import './gated.js';

const SITE = 'https://moodle.test';
const TOKEN_FILE = statePath('auth', 'moodle-token.json');
const PROXIED = /^\/moodle\/file\/[0-9a-f-]{36}$/;

const FILE = {
  strategy: 'moodle-file',
  fileurl: `${SITE}/webservice/pluginfile.php/9/mod_resource/content/1/notes.pdf`,
  filename: 'notes.pdf',
};
const STREAM = {
  strategy: 'videostream',
  pageUrl: `${SITE}/mod/videostream/view.php?id=30`,
  courseId: '5',
};
const DRIVE = (id) => ({
  strategy: 'google-drive',
  pageUrl: `https://drive.google.com/file/d/${id}/view`,
});
const LINK = (path) => ({ strategy: 'direct-url', pageUrl: `https://cdn.test/${path}` });
const YOUTUBE = { strategy: 'youtube-playlist', url: 'https://www.youtube.com/watch?v=abc' };
const ZOOM = { strategy: 'zoom', pageUrl: 'https://zoom.test/rec/share/abc' };

const json = (body) =>
  new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
const typed = (type, headers) =>
  new Response(null, { status: 200, headers: { 'content-type': type, ...headers } });

function configured(t, { token = true } = {}) {
  setCurrentSite(SITE);
  if (token) writeTokenFile(TOKEN_FILE, { site: SITE, wstoken: 'secret-wstoken', userid: 7 });
  t.after(() => {
    fs.rmSync(TOKEN_FILE, { force: true });
    setCurrentSite(null);
  });
}

// Records every URL fetched; `answer(url)` decides what each one gets.
function stubFetch(t, answer) {
  const asked = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    asked.push(String(url));
    return answer(new URL(String(url)));
  });
  return asked;
}

// One /resolve of a row → { status, body, logged }, `logged` being the route's result lines.
async function resolve(t, recording, { name = 'L', ...options } = {}) {
  const log = t.mock.method(console, 'log', () => {});
  const answer = { status: null, body: null };
  const res = {
    set: () => res,
    status: (code) => ((answer.status = code), res),
    json: (body) => ((answer.body = body), res),
    on() {},
  };
  try {
    await handleResolve(
      { body: { ref: encodeRef(recording), course: 'C', name, ...options }, headers: {} },
      res,
    );
  } finally {
    answer.logged = log.mock.calls
      .map((c) => String(c.arguments[0]))
      .filter((line) => line.startsWith('↳ /resolve'));
    log.mock.restore();
  }
  return answer;
}

test('the Item fields each source decides: media, probe verdict, refusal, expandable', () => {
  setCurrentSite(null);
  cacheProbe('item-seen', 'audio', 'a.mp3');
  cacheProbe('https://cdn.test/item-dead', null, null, 'missing');
  const playlist = { strategy: 'youtube-playlist', pageUrl: 'https://www.youtube.com/playlist?a' };
  const refusal = { code: 'material_type_unsupported', params: { file: 'n.zip', ext: 'zip' } };
  const cases = [
    [FILE, { media: 'material' }],
    [
      { ...FILE, filename: 'n.zip' },
      { media: 'material', unsupported: refusal },
    ],
    [{ ...FILE, filename: 'n.zip', assignment: 'HW' }, { media: 'assignment' }],
    [{ ...FILE, filename: 'n.mp3', audio: true }, { media: 'audio' }],
    [STREAM, { media: 'video' }],
    [{ strategy: 'biu-video', objectKey: 'a/b' }, { media: 'video' }],
    [DRIVE('item-new'), { media: 'unknown' }],
    [DRIVE('item-seen'), { media: 'unknown', resolvedMedia: 'audio' }],
    [LINK('item-new'), { media: 'unknown' }],
    [LINK('item-dead'), { media: 'unknown', resolvedMedia: 'unsupported' }],
    [playlist, { media: 'video', expandable: true }],
    [YOUTUBE, { media: 'video' }],
    [ZOOM, { media: 'video' }],
  ];
  for (const [recording, expected] of cases) {
    const { media, resolvedMedia, unsupported, expandable } = toItem(recording);
    assert.deepEqual(
      { media, resolvedMedia, unsupported, expandable },
      { resolvedMedia: undefined, unsupported: undefined, expandable: false, ...expected },
      JSON.stringify(recording),
    );
  }
});

// ── the two Moodle sources: the same refusals, before and during the Moodle call ────────────────

for (const row of [FILE, STREAM]) {
  test(`${row.strategy}: no site, another site and no token are refused before any request`, async (t) => {
    const asked = stubFetch(t, () => json({}));
    setCurrentSite(null);
    const none = await resolve(t, row);
    assert.equal(none.status, 409);
    assert.equal(none.body.code, 'moodle_site_not_configured');

    configured(t, { token: false });
    const moved = JSON.parse(JSON.stringify(row).replaceAll(SITE, 'https://other.test'));
    const other = await resolve(t, moved);
    assert.equal(other.status, 400);
    assert.equal(other.body.code, 'course_url_unsupported_site');
    assert.equal(other.body.params.site, SITE);

    const signedOut = await resolve(t, row);
    assert.equal(signedOut.status, 401);
    assert.deepEqual(signedOut.body, {
      status: 'reconnect',
      code: 'moodle_reconnect_required',
      params: {},
    });
    assert.deepEqual(signedOut.logged, ['↳ /resolve → reconnect (401)']);
    assert.deepEqual(asked, []);
  });

  test(`${row.strategy}: a dead token is 401 and marks the login expired`, async (t) => {
    configured(t);
    t.mock.method(console, 'warn', () => {});
    stubFetch(t, () => json({ exception: 'x', errorcode: 'invalidtoken', message: 'bad' }));
    const res = await resolve(t, row, { forceCapture: true });
    assert.equal(res.status, 401);
    assert.equal(res.body.code, 'moodle_reconnect_required');
    assert.deepEqual(res.logged, ['↳ /resolve → reconnect (401)']);
    assert.equal(siteAuth().auth.status().expired, true);
  });

  test(`${row.strategy}: a wall is 503 site_blocked, a network failure 503 site_unreachable`, async (t) => {
    configured(t);
    t.mock.method(console, 'warn', () => {});
    stubFetch(t, () => {
      throw new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED') });
    });
    const down = await resolve(t, row, { forceCapture: true });
    assert.equal(down.status, 503);
    assert.equal(down.body.code, 'site_unreachable');
    assert.equal(down.body.params.host, 'moodle.test');
    assert.equal('status' in down.body, false);
    assert.equal(down.logged.length, 1);
    t.mock.restoreAll();

    t.mock.method(console, 'warn', () => {});
    stubFetch(t, () => new Response('<html></html>', { headers: { 'content-type': 'text/html' } }));
    const walled = await resolve(t, row, { forceCapture: true });
    assert.equal(walled.status, 503);
    assert.equal(walled.body.status, 'blocked');
    assert.equal(walled.body.code, 'site_blocked');
    assert.equal(walled.logged.length, 1);
  });
}

test('moodle-file: one fetch target with its filename, then replayed with no preflight', async (t) => {
  configured(t);
  const asked = stubFetch(t, () => typed('application/pdf'));
  const res = await resolve(t, FILE, { name: 'File' });
  assert.equal(res.status, 200);
  const [target] = res.body.targets;
  assert.match(target.url, PROXIED);
  assert.deepEqual(res.body, {
    media: 'material',
    targets: [
      { name: 'File', tool: 'fetch', url: target.url, fromCache: true, filename: 'notes.pdf' },
    ],
  });
  assert.deepEqual(res.logged, ['↳ /resolve → ok (1 target, material)']);

  assert.deepEqual((await resolve(t, FILE, { name: 'File' })).body, res.body);
  assert.equal(asked.length, 1, 'the replay asked Moodle nothing');
  const forced = await resolve(t, FILE, { name: 'File', forceCapture: true });
  assert.notEqual(forced.body.targets[0].url, target.url);
  assert.equal(asked.length, 2);
});

test('moodle-file: a type no material can have is refused before the site is even looked up', async (t) => {
  setCurrentSite(null);
  const asked = stubFetch(t, () => json({}));
  const res = await resolve(t, { ...FILE, filename: 'notes.zip' });
  assert.equal(res.status, 422);
  assert.deepEqual(res.body, {
    status: 'unsupported',
    message: 'notes.zip: type not supported',
    code: 'material_type_unsupported',
    params: { file: 'notes.zip', ext: 'zip' },
  });
  assert.deepEqual(res.logged, ['↳ /resolve → unsupported (422): notes.zip: type not supported']);
  assert.deepEqual(asked, []);
});

test('videostream: an .mp4 on the Moodle host itself is proxied through auto', async (t) => {
  configured(t);
  const html = `<source src="${SITE}/media/a.mp4" type="video/mp4" />`;
  stubFetch(t, () => json({ templates: [{ id: 'main', html }] }));
  const res = await resolve(t, STREAM, { name: 'OnSite', forceCapture: true });
  assert.equal(res.status, 200);
  const [target] = res.body.targets;
  assert.match(target.url, PROXIED);
  assert.deepEqual(res.body, {
    media: 'video',
    targets: [{ name: 'OnSite', tool: 'curl', url: target.url, headers: [], fromCache: true }],
  });
  assert.deepEqual(res.logged, ['↳ /resolve → ok (1 target, video)']);
});

// ── a ref that names nothing to download ────────────────────────────────────────────────────────

test('a row missing what its source downloads from is 400 on `ref`, whatever else is wrong', async (t) => {
  setCurrentSite(null);
  const asked = stubFetch(t, () => json({}));
  const bare = [{ strategy: 'videostream' }, { strategy: 'biu-video' }, { strategy: 'zoom' }];
  for (const row of bare) {
    const res = await resolve(t, row);
    assert.equal(res.status, 400, row.strategy);
    assert.deepEqual(res.body, {
      error: 'ref is not downloadable',
      code: 'invalid_request',
      params: { field: 'ref' },
    });
    assert.deepEqual(res.logged, []);
  }
  assert.deepEqual(asked, []);
});

// ── the off-site sources ────────────────────────────────────────────────────────────────────────

test('google-drive: a video goes to yt-dlp, an audio file to curl, anything else is 422', async (t) => {
  let file = 'lecture.mp4';
  const asked = stubFetch(t, () =>
    typed('application/octet-stream', {
      'content-disposition': `attachment; filename="${file}"`,
    }),
  );
  const video = DRIVE('src-video');
  const res = await resolve(t, video, { name: 'D1' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, {
    media: 'video',
    targets: [{ name: 'D1', tool: 'ytdlp', url: video.pageUrl, fromCache: false }],
  });
  assert.deepEqual(res.logged, ['↳ /resolve → ok (1 target, video)']);
  const again = await resolve(t, video, { name: 'D1' });
  assert.equal(again.body.targets[0].fromCache, true);
  assert.equal(asked.length, 1);
  await resolve(t, video, { name: 'D1', forceCapture: true });
  assert.equal(asked.length, 2, 'forceCapture probes again');

  file = 'lecture.m4a';
  const audio = await resolve(t, DRIVE('src-audio'), { name: 'D2' });
  assert.deepEqual(audio.body, {
    media: 'audio',
    targets: [
      {
        name: 'D2',
        tool: 'curl',
        url: 'https://drive.google.com/uc?export=download&id=src-audio&confirm=t',
        headers: [],
        fromCache: false,
        filename: 'lecture.m4a',
      },
    ],
  });
  assert.deepEqual(audio.logged, ['↳ /resolve → ok (1 target, audio)']);

  file = 'notes.zip';
  const zip = DRIVE('src-zip');
  const refused = await resolve(t, zip, { name: 'D3' });
  assert.equal(refused.status, 422);
  assert.equal(refused.body.status, 'unsupported');
  assert.equal(refused.body.code, 'link_not_a_video');
  assert.deepEqual(refused.body.params, { source: 'drive', url: zip.pageUrl, ext: 'zip' });
});

test('direct-url: a video goes to yt-dlp, an audio file to curl, and both replay', async (t) => {
  const asked = stubFetch(t, (url) =>
    typed(url.pathname.endsWith('.mp3') ? 'audio/mpeg' : 'video/mp4'),
  );
  const video = LINK('src/a.mp4');
  const res = await resolve(t, video, { name: 'U1' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, {
    media: 'video',
    targets: [{ name: 'U1', tool: 'ytdlp', url: video.pageUrl, fromCache: false }],
  });
  assert.deepEqual(res.logged, ['↳ /resolve → ok (1 target, video)']);

  const audio = LINK('src/a.mp3');
  const heard = await resolve(t, audio, { name: 'U2' });
  const target = { name: 'U2', tool: 'curl', url: audio.pageUrl, headers: [], filename: 'a.mp3' };
  assert.deepEqual(heard.body, { media: 'audio', targets: [{ ...target, fromCache: false }] });
  assert.deepEqual(heard.logged, ['↳ /resolve → ok (1 target, audio)']);

  const replayed = await resolve(t, audio, { name: 'U2' });
  assert.deepEqual(replayed.body.targets, [{ ...target, fromCache: true }]);
  assert.equal(asked.length, 2);
});

test('direct-url: a dead link is 422, an unreadable host reaches the backstop', async (t) => {
  stubFetch(t, (url) => new Response(null, { status: url.pathname.includes('gone') ? 404 : 403 }));
  const gone = LINK('src/gone');
  const dead = await resolve(t, gone);
  assert.equal(dead.status, 422);
  assert.equal(dead.body.code, 'link_dead');
  assert.deepEqual(dead.body.params, { url: gone.pageUrl });
  await assert.rejects(resolve(t, LINK('src/closed')), (e) => e.code === 'link_probe_inconclusive');
});

test('youtube-playlist: an expanded entry goes to yt-dlp with no request, and replays', async (t) => {
  const asked = stubFetch(t, () => json({}));
  const target = { name: 'Y1', tool: 'ytdlp', url: YOUTUBE.url };
  const res = await resolve(t, YOUTUBE, { name: 'Y1' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { media: 'video', targets: [{ ...target, fromCache: false }] });
  assert.deepEqual(res.logged, ['↳ /resolve → ok (1 target, video)']);
  const again = await resolve(t, YOUTUBE, { name: 'Y1' });
  assert.deepEqual(again.body.targets, [{ ...target, fromCache: true }]);
  assert.deepEqual(asked, []);
});

// ── zoom ────────────────────────────────────────────────────────────────────────────────────────

const clip = (n) => ({
  url: `https://ssrweb.zoom.test/${n}.mp4`,
  headers: [{ name: 'cookie', value: `c=${n}` }],
});
const clipTarget = (name, n, fromCache) => ({ name, tool: 'curl', ...clip(n), fromCache });

// A zoom session on a fake browser whose captures return `clips()`; → the options each one was given.
function zoomShare(t, clips) {
  const page = Object.assign(new EventEmitter(), { evaluate: async () => {} });
  const browser = Object.assign(new EventEmitter(), {
    newContext: async () => ({ newPage: async () => page }),
    close: async () => {},
  });
  t.after(configureSessions({ zoom: { launch: async () => browser } }));
  const captures = [];
  t.mock.method(ZoomExtractor.prototype, '_captureVideo', async (on, recording, opts) => {
    assert.equal(on, page);
    assert.equal(recording.pageUrl, ZOOM.pageUrl);
    captures.push(opts);
    return clips();
  });
  return captures;
}

test('zoom: a single clip keeps the name, a pair is split into .1 and .2, and both replay', async (t) => {
  let clips = [clip(1)];
  const captures = zoomShare(t, () => clips);
  const one = await resolve(t, ZOOM, { name: 'Z1' });
  assert.equal(one.status, 200);
  assert.deepEqual(one.body, { media: 'video', targets: [clipTarget('Z1', 1, false)] });
  assert.deepEqual(one.logged, ['↳ /resolve → ok (1 targets, video)']);

  clips = [clip(1), clip(2)];
  const pair = await resolve(t, ZOOM, { name: 'Z2' });
  assert.deepEqual(pair.body.targets, [clipTarget('Z2.1', 1, false), clipTarget('Z2.2', 2, false)]);
  assert.deepEqual(pair.logged, ['↳ /resolve → ok (2 targets, video)']);
  const again = await resolve(t, ZOOM, { name: 'Z2' });
  assert.deepEqual(again.body.targets, [clipTarget('Z2.1', 1, true), clipTarget('Z2.2', 2, true)]);
  assert.equal(captures.length, 2);
});

test('zoom: `only` answers the one named clip, capturing the whole share when it must', async (t) => {
  let clips = [clip(1), clip(2)];
  const captures = zoomShare(t, () => clips);
  const second = await resolve(t, ZOOM, { name: 'O1.2', only: true });
  assert.deepEqual(second.body.targets, [clipTarget('O1.2', 2, false)]);
  const first = await resolve(t, ZOOM, { name: 'O1.1', only: true });
  assert.deepEqual(first.body.targets, [clipTarget('O1.1', 1, true)]);
  assert.equal(captures.length, 1);
  const forced = await resolve(t, ZOOM, { name: 'O1.1', only: true, forceCapture: true });
  assert.deepEqual(forced.body.targets, [clipTarget('O1.1', 1, false)]);
  assert.equal(captures.length, 2);

  // A share that now holds one clip still answers it; a pair without the asked name does not.
  clips = [clip(3)];
  const lone = await resolve(t, ZOOM, { name: 'O2.1', only: true });
  assert.deepEqual(lone.body.targets, [clipTarget('O2.1', 3, false)]);
  // A lecture merely named like a half is never saved under its base, nor cached: it may be a missed pair's clip.
  const dotted = await resolve(t, ZOOM, { name: '8.2', only: true });
  assert.deepEqual(dotted.body.targets, [clipTarget('8.2', 3, false)]);
  const replay = await resolve(t, ZOOM, { name: '8.2', only: true });
  assert.deepEqual(replay.body.targets, [clipTarget('8.2', 3, false)]);
  assert.equal(captures.length, 5);
  const base = await resolve(t, ZOOM, { name: '8' });
  assert.deepEqual(base.body.targets, [clipTarget('8', 3, false)]);
  clips = [clip(1), clip(2)];
  await assert.rejects(
    resolve(t, ZOOM, { name: 'O3', only: true }),
    (e) => e.code === 'zoom_clip_missing' && e.params.name === 'O3',
  );
});

test('zoom: the stored passcode reaches the gate, and a refused one is 409 with the target', async (t) => {
  passcodes.save({ course: 'C', passcode: 'course-code', scope: 'course' });
  passcodes.save({ course: 'C', name: 'P2', passcode: 'lecture-code', scope: 'lecture' });
  t.after(() => fs.rmSync(statePath('auth', 'zoom-passcodes.json'), { force: true }));
  let refusal = null;
  const captures = zoomShare(t, () => {
    if (refusal) throw refusal;
    return [clip(1)];
  });
  await resolve(t, ZOOM, { name: 'P1' });
  await resolve(t, ZOOM, { name: 'P2' });
  assert.deepEqual(
    captures.map((o) => o.passcode),
    ['course-code', 'lecture-code'],
  );

  refusal = new PasscodeError('incorrect');
  const res = await resolve(t, ZOOM, { name: 'P3' });
  assert.equal(res.status, 409);
  assert.deepEqual(res.body, {
    status: 'passcode',
    reason: 'incorrect',
    course: 'C',
    name: 'P3',
    code: 'zoom_passcode_required',
    params: { reason: 'incorrect', course: 'C', name: 'P3' },
  });
  assert.deepEqual(res.logged, ['↳ /resolve → passcode incorrect (409)']);
});

test('zoom: refreshing one half of a split pair uses the passcode saved for its lecture', async (t) => {
  passcodes.save({ course: 'C', passcode: 'course-code', scope: 'course' });
  passcodes.save({ course: 'C', name: 'S1', passcode: 'lecture-code', scope: 'lecture' });
  t.after(() => fs.rmSync(statePath('auth', 'zoom-passcodes.json'), { force: true }));
  let clips = [clip(1), clip(2)];
  const captures = zoomShare(t, () => clips);
  const refresh = { name: 'S1.2', only: true, forceCapture: true };
  await resolve(t, ZOOM, { name: 'S1' });
  const res = await resolve(t, ZOOM, refresh);
  assert.deepEqual(res.body.targets, [clipTarget('S1.2', 2, false)]);
  // A capture that missed the second clip caches nothing; the row still has its pair.
  clips = [clip(1)];
  await resolve(t, ZOOM, refresh);
  const kept = await resolve(t, ZOOM, { name: 'S1' });
  assert.deepEqual(kept.body.targets, [clipTarget('S1.1', 1, true), clipTarget('S1.2', 2, true)]);
  await resolve(t, ZOOM, refresh);
  // One saved from this half's own 409 prompt wins.
  passcodes.save({ course: 'C', name: 'S1.2', passcode: 'half-code', scope: 'lecture' });
  await resolve(t, ZOOM, refresh);
  assert.deepEqual(
    captures.map((o) => o.passcode),
    ['lecture-code', 'lecture-code', 'lecture-code', 'lecture-code', 'half-code'],
  );
});

test('zoom: a passcode typed course-wide is the one the retry uses, over a stale override', async (t) => {
  const store = statePath('auth', 'zoom-passcodes.json');
  t.after(() => fs.rmSync(store, { force: true }));
  passcodes.save({ course: 'C', name: 'W1', passcode: 'stale-whole', scope: 'lecture' });
  passcodes.save({ course: 'C', name: 'H1', passcode: 'stale-base', scope: 'lecture' });
  let clips = [clip(1), clip(2)];
  const captures = zoomShare(t, () => clips);
  await resolve(t, ZOOM, { name: 'H1' });
  for (const name of ['W1', 'H1.2', 'F1'])
    passcodes.save({ course: 'C', name, passcode: 'typed', scope: 'course' });
  await resolve(t, ZOOM, { name: 'H1.2', only: true, forceCapture: true });
  clips = [clip(1)];
  await resolve(t, ZOOM, { name: 'W1', forceCapture: true });
  assert.deepEqual(
    captures.slice(1).map((o) => o.passcode),
    ['typed', 'typed'],
  );
  // The base's override stays, and a lecture with none gets no entry.
  assert.deepEqual(JSON.parse(fs.readFileSync(store, 'utf8')).lectures, {
    'C/W1': 'typed',
    'C/H1': 'stale-base',
    'C/H1.2': 'typed',
  });
});

test('zoom: a lecture merely named like a half keeps the course passcode, else tries the base one', async (t) => {
  passcodes.save({ course: 'C', name: 'N8', passcode: 'other-lecture', scope: 'lecture' });
  t.after(() => fs.rmSync(statePath('auth', 'zoom-passcodes.json'), { force: true }));
  const captures = zoomShare(t, () => [clip(1)]);
  const refresh = { name: 'N8.2', only: true, forceCapture: true };
  await resolve(t, ZOOM, refresh);
  passcodes.save({ course: 'C', passcode: 'course-code', scope: 'course' });
  await resolve(t, ZOOM, { name: 'N8.2', forceCapture: true });
  await resolve(t, ZOOM, refresh);
  assert.deepEqual(
    captures.map((o) => o.passcode),
    ['other-lecture', 'course-code', 'course-code'],
  );
});
