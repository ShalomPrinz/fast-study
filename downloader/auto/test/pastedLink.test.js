// A link pasted into the manual form: video is a yt-dlp target off the Moodle host and a proxied curl
// target on it (gated probe, never the replay cache); audio is a curl target with its `filename`.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'autodl-pasted-'));
process.env.FASTSTUDY_STATE_DIR = STATE_DIR;
process.on('exit', () => fs.rmSync(STATE_DIR, { recursive: true, force: true }));

import express from 'express';
import { setCurrentSite } from '../src/moodle/site.js';
import { handleMoodleFile, handleResolve } from '../src/http/server.js';
import { getCap } from '../src/core/replayCache.js';
import { moodleGate } from '../src/moodle/gate.js';
import { PASTED_PROBE_TIMEOUT_MS } from '../src/lib/probeUrl.js';
import './gated.js';

const VIDEO = Buffer.from('\x00\x00\x00\x18ftypmp42 pasted stand-in');
const AUDIO = Buffer.from('ID3 pasted audio stand-in');
const hits = [];

// The Moodle host: a video, a PDF and a page.
const moodle = http.createServer((req, res) => {
  hits.push(req.url);
  if (req.url === '/media/lecture.mp4') {
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': String(VIDEO.length) });
    return res.end(req.method === 'HEAD' ? undefined : VIDEO);
  }
  if (req.url === '/media/lecture.mp3' || req.url === '/media/stream') {
    res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': String(AUDIO.length) });
    return res.end(req.method === 'HEAD' ? undefined : AUDIO);
  }
  if (req.url === '/media/notes.pdf') {
    res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': '4' });
    return res.end(req.method === 'HEAD' ? undefined : '%PDF');
  }
  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end(req.method === 'HEAD' ? undefined : '<html></html>');
});
await new Promise((r) => moodle.listen(0, '127.0.0.1', r));
const SITE = `http://127.0.0.1:${moodle.address().port}`;
setCurrentSite(SITE);

const app = express();
app.use(express.json());
app.post('/resolve', handleResolve);
app.get('/moodle/file/:id', handleMoodleFile);
const auto = await new Promise((resolve) => {
  const s = app.listen(0, '127.0.0.1', () => resolve(s));
});
const AUTO = `http://127.0.0.1:${auto.address().port}`;

test.after(() => {
  for (const s of [moodle, auto]) {
    s.closeAllConnections();
    s.close();
  }
});

const WAIT = { 'X-FastStudy-Moodle-Wait': '1' };

async function paste(url, name, headers = {}) {
  const res = await fetch(`${AUTO}/resolve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ url, course: 'C', name, kind: 'lecture' }),
  });
  return { status: res.status, body: await res.json() };
}

// Answers the off-site probe with `headers`; calls to auto itself pass through.
function offSite(t, headers, status = 200) {
  const real = globalThis.fetch;
  const seen = [];
  t.mock.method(globalThis, 'fetch', (input, init) => {
    if (String(input).startsWith(AUTO)) return real(input, init);
    seen.push(String(input));
    return Promise.resolve(new Response(null, { status, headers }));
  });
  return seen;
}

test('an off-site video link stays a yt-dlp target with no network call', async (t) => {
  const seen = offSite(t, { 'Content-Type': 'video/mp4' });
  const { status, body } = await paste('https://videos.example.test/l1.mp4', 'Off');
  assert.equal(status, 200);
  assert.deepEqual(body, {
    media: 'video',
    targets: [
      { name: 'Off', tool: 'ytdlp', url: 'https://videos.example.test/l1.mp4', fromCache: false },
    ],
  });
  assert.deepEqual(seen, []);
});

test('an extension-less off-site link whose probe hangs falls back to yt-dlp within the short timeout', async (t) => {
  const real = globalThis.fetch;
  const timeouts = [];
  t.mock.method(globalThis, 'fetch', (input, init) => {
    if (String(input).startsWith(AUTO)) return real(input, init);
    timeouts.push(init.signal);
    return new Promise((_, reject) =>
      init.signal.addEventListener('abort', () => reject(init.signal.reason)),
    );
  });
  t.mock.method(AbortSignal, 'timeout', (ms) => {
    const c = new AbortController();
    setTimeout(() => c.abort(new Error('timeout')), 10).unref();
    timeouts.push(ms);
    return c.signal;
  });
  const { status, body } = await paste('https://hung.example.test/watch?v=1', 'Hung');
  assert.equal(status, 200);
  assert.equal(body.targets[0].tool, 'ytdlp');
  assert.ok(timeouts.includes(PASTED_PROBE_TIMEOUT_MS));
});

test('a YouTube link goes straight to yt-dlp with no probe', async (t) => {
  const seen = offSite(t, { 'Content-Type': 'audio/mpeg' });
  for (const u of [
    'https://www.youtube.com/watch?v=1',
    'https://youtu.be/abc',
    'https://music.youtube.com/watch?v=2',
    'https://m.youtube.com/watch?v=3',
  ]) {
    const { status, body } = await paste(u, 'Tube');
    assert.equal(status, 200);
    assert.equal(body.targets[0].tool, 'ytdlp', u);
  }
  assert.deepEqual(seen, []);
});

test('an unparsable link (space in host) is a yt-dlp target with no probe, not a 500', async (t) => {
  const seen = offSite(t, { 'Content-Type': 'audio/mpeg' });
  const { status, body } = await paste('https://exa mple.com/x', 'Bad');
  assert.equal(status, 200);
  assert.equal(body.targets[0].tool, 'ytdlp');
  assert.deepEqual(seen, []);
});

test('an off-site link the probe cannot read is still a yt-dlp target', async (t) => {
  offSite(t, {}, 500);
  const { status, body } = await paste('https://www.youtube.example/watch?v=1', 'Tube');
  assert.equal(status, 200);
  assert.equal(body.media, 'video');
  assert.equal(body.targets[0].tool, 'ytdlp');
});

test('an off-site audio link is a curl target with its filename', async (t) => {
  const seen = offSite(t, { 'Content-Type': 'audio/mpeg' });
  const { status, body } = await paste('https://cdn.example.test/dl/rec.m4a', 'Aud');
  assert.equal(status, 200);
  assert.deepEqual(body, {
    media: 'audio',
    targets: [
      {
        name: 'Aud',
        tool: 'curl',
        url: 'https://cdn.example.test/dl/rec.m4a',
        headers: [],
        fromCache: false,
        filename: 'rec.m4a',
      },
    ],
  });
  assert.deepEqual(seen, [], 'the extension decides, no probe');
});

test('an off-site audio link naming no file takes its extension from the content type', async (t) => {
  offSite(t, { 'Content-Type': 'audio/ogg' });
  const { body } = await paste('https://cdn.example.test/asset', 'Opaque');
  assert.equal(body.media, 'audio');
  assert.equal(body.targets[0].filename, 'asset.ogg');
});

test('an off-site PDF is not audio and not refused: it goes to yt-dlp as before', async (t) => {
  offSite(t, { 'Content-Type': 'application/pdf' });
  const { body } = await paste('https://cdn.example.test/notes.pdf', 'Pdf');
  assert.equal(body.media, 'video');
});

test('a Moodle-host audio link is a proxied curl target with its filename', async () => {
  const { status, body } = await paste(`${SITE}/media/lecture.mp3`, 'OnAudio');
  assert.equal(status, 200);
  assert.equal(body.media, 'audio');
  const [target] = body.targets;
  assert.equal(target.tool, 'curl');
  assert.equal(target.filename, 'lecture.mp3');
  assert.match(target.url, /^\/moodle\/file\/[0-9a-f-]{36}$/);
  assert.equal(getCap('C', 'OnAudio', 'lecture', 'audio'), null);
  const streamed = await fetch(`${AUTO}${target.url}`, { headers: WAIT });
  assert.deepEqual(Buffer.from(await streamed.arrayBuffer()), AUDIO);
});

test('a Moodle-host audio link with no filename in its path gets one from the content type', async () => {
  const { body } = await paste(`${SITE}/media/stream`, 'OnOpaque');
  assert.equal(body.media, 'audio');
  assert.equal(body.targets[0].filename, 'stream.mp3');
});

test('a Moodle-host video is a proxied curl target, and the replay cache stays empty', async () => {
  hits.length = 0;
  const { status, body } = await paste(`${SITE}/media/lecture.mp4`, 'On');
  assert.equal(status, 200);
  assert.equal(body.media, 'video');
  const [target] = body.targets;
  assert.equal(target.tool, 'curl');
  assert.match(target.url, /^\/moodle\/file\/[0-9a-f-]{36}$/);
  // A restart forgets the id, so server/ must be told it is worth a re-resolve.
  assert.equal(target.fromCache, true);
  assert.ok(hits.length > 0, 'the link was probed fresh');
  assert.equal(getCap('C', 'On', 'lecture', 'video'), null);

  const streamed = await fetch(`${AUTO}${target.url}`, { headers: WAIT });
  assert.deepEqual(Buffer.from(await streamed.arrayBuffer()), VIDEO);
});

for (const [label, pathname, ext] of [
  ['a PDF', '/media/notes.pdf', 'pdf'],
  ['a page', '/page/syllabus', null],
]) {
  test(`a Moodle-host link to ${label} is 422 link_not_a_video`, async () => {
    const url = `${SITE}${pathname}`;
    const { status, body } = await paste(url, `N-${label}`);
    assert.equal(status, 422);
    assert.equal(body.code, 'link_not_a_video');
    assert.deepEqual(body.params, { source: 'link', url, ext });
  });
}

test('a click while the lock is taken is 429 moodle_busy, before Moodle sees anything', async () => {
  let end;
  const ended = new Promise((r) => (end = r));
  const holder = moodleGate.run({}, async () => {
    await moodleGate.enter('x');
    await ended;
  });
  await new Promise((r) => setImmediate(r));
  hits.length = 0;
  const { status, body } = await paste(`${SITE}/media/lecture.mp4`, 'Busy');
  assert.equal(status, 429);
  assert.equal(body.code, 'moodle_busy');
  assert.deepEqual(hits, []);
  end();
  await holder;
});

test('a non-http(s) url is 400 invalid_request on url', async () => {
  const { status, body } = await paste('ftp://videos.example.test/l1.mp4', 'Bad');
  assert.equal(status, 400);
  assert.deepEqual(body.params, { field: 'url' });
});
