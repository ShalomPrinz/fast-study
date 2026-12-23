// Audio as a lecture source: the Moodle row, its listing order, the Drive and direct-URL resolvers.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const STATE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'autodl-audio-'));
process.env.FASTSTUDY_STATE_DIR = STATE_DIR;
process.on('exit', () => fs.rmSync(STATE_DIR, { recursive: true, force: true }));

import { setCurrentSite } from '../src/moodle/site.js';
import { listRecordings } from '../src/core/core.js';
import { DirectUrlExtractor } from '../src/extractors/DirectUrlExtractor.js';
import { GoogleDriveExtractor } from '../src/extractors/GoogleDriveExtractor.js';
import { toItem } from '../src/http/server.js';
import { MoodleFileExtractor } from '../src/extractors/MoodleFileExtractor.js';
import { gated } from './gated.js';

const SITE = 'https://moodle.test';
setCurrentSite(SITE);

const file = (filename, mimetype) => ({
  type: 'file',
  filename,
  mimetype,
  fileurl: `${SITE}/webservice/pluginfile.php/1/mod_resource/content/1/${filename}`,
});
const resource = (id, name, ...files) => ({
  id,
  name,
  modname: 'resource',
  visible: 1,
  uservisible: true,
  url: `${SITE}/mod/resource/view.php?id=${id}`,
  contents: files,
});

test('an audio resource lists as media audio, its ref carrying audio and a filename with extension', () => {
  const sections = [
    { name: 'Week 1', modules: [resource(1, 'Rec', file('rec.mp3', 'audio/mpeg'))] },
  ];
  const [row] = listRecordings(sections, '5');
  assert.equal(row.strategy, 'moodle-file');
  assert.equal(row.audio, true);
  assert.equal(row.filename, 'rec.mp3');
  assert.equal(toItem(row).media, 'audio');
  assert.equal(toItem(row).unsupported, undefined);
});

test('an extensionless audio file gets its extension from the mimetype', () => {
  const x = new MoodleFileExtractor();
  const [row] = x.toRecordings({
    modType: 'resource',
    title: 'T',
    fileurl: `${SITE}/f`,
    filename: 'recording',
    mimetype: 'audio/mp4',
    kind: 'lecture',
    sectionName: 'S',
  });
  assert.equal(row.filename, 'recording.m4a');
});

test('a material and an audio keep their own media; an unlisted audio is a refused material row', () => {
  const sections = [
    {
      name: 'S',
      modules: [
        resource(1, 'Slides', file('s.pdf', 'application/pdf')),
        resource(2, 'Old', file('o.amr', 'audio/amr')),
      ],
    },
  ];
  const [pdf, amr] = listRecordings(sections, '5').map(toItem);
  assert.equal(pdf.media, 'material');
  assert.equal(amr.media, 'material');
  assert.equal(amr.unsupported.code, 'material_type_unsupported');
});

test('audio rows are listed after the rest of their section, nothing hidden', () => {
  const sections = [
    {
      name: 'W1',
      modules: [
        resource(1, 'A-audio', file('a.mp3', 'audio/mpeg')),
        resource(2, 'B-slides', file('b.pdf', 'application/pdf')),
        resource(3, 'C-audio', file('c.wav', 'audio/wav')),
      ],
    },
    { name: 'W2', modules: [resource(4, 'D-slides', file('d.pdf', 'application/pdf'))] },
  ];
  const titles = listRecordings(sections, '5').map((r) => r.title);
  assert.deepEqual(titles, ['B-slides', 'A-audio', 'C-audio', 'D-slides']);
});

const ID = 'audio-drive-id';
// Drive answering the anonymous download with a Content-Disposition name.
function driveStub(t, disposition) {
  t.mock.method(globalThis, 'fetch', async () => {
    return {
      headers: { get: (h) => (h.toLowerCase() === 'content-disposition' ? disposition : null) },
      body: { cancel: async () => {} },
      text: async () => '',
    };
  });
}

test('a Drive audio file resolves as a curl target with its filename', async (t) => {
  driveStub(t, 'attachment; filename="lecture.m4a"');
  const { media, targets } = await new GoogleDriveExtractor().resolve(
    { pageUrl: `https://drive.google.com/file/d/${ID}/view`, strategy: 'google-drive' },
    {
      course: 'C',
      name: 'L1',
      kind: 'lecture',
      forceCapture: true,
    },
  );
  assert.equal(media, 'audio');
  assert.deepEqual(targets, [
    {
      name: 'L1',
      tool: 'curl',
      url: `https://drive.google.com/uc?export=download&id=${ID}&confirm=t`,
      headers: [],
      fromCache: false,
      filename: 'lecture.m4a',
    },
  ]);
});

test('a Drive file that is neither video nor audio is still link_not_a_video', async (t) => {
  driveStub(t, 'attachment; filename="notes.zip"');
  await assert.rejects(
    new GoogleDriveExtractor().resolve(
      {
        pageUrl: `https://drive.google.com/file/d/${ID}z/view`,
        strategy: 'google-drive',
      },
      {
        course: 'C',
        name: 'L1',
        kind: 'lecture',
        forceCapture: true,
      },
    ),
    (e) => e.code === 'link_not_a_video' && e.params.ext === 'zip',
  );
});

test('a direct-url audio link resolves off-site as a plain curl target with its filename', async (t) => {
  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response(null, { status: 200, headers: { 'content-type': 'audio/mpeg' } }),
  );
  const url = 'https://cdn.example.test/files/rec.mp3';
  const { media, targets } = await new DirectUrlExtractor().resolve(
    { pageUrl: url, strategy: 'direct-url', kind: 'lecture' },
    {
      course: 'C',
      name: 'L1',
      kind: 'lecture',
      forceCapture: true,
    },
  );
  assert.equal(media, 'audio');
  assert.deepEqual(targets, [
    { name: 'L1', tool: 'curl', url, headers: [], fromCache: false, filename: 'rec.mp3' },
  ]);
});

test('a direct-url audio link redirecting onto the Moodle host is proxied, through the gate', async (t) => {
  const answers = {
    'https://short.test/a': { status: 302, headers: { location: `${SITE}/media/a.flac` } },
    [`${SITE}/media/a.flac`]: { status: 200, headers: { 'content-type': 'audio/flac' } },
  };
  t.mock.method(globalThis, 'fetch', async (url) => new Response(null, answers[String(url)]));
  const { targets } = await gated(() =>
    new DirectUrlExtractor().resolve(
      { pageUrl: 'https://short.test/a', strategy: 'direct-url', kind: 'lecture' },
      {
        course: 'C',
        name: 'L2',
        kind: 'lecture',
        forceCapture: true,
      },
    ),
  );
  assert.match(targets[0].url, /^\/moodle\/file\//);
  assert.equal(targets[0].filename, 'a.flac');
});

test('a direct-url PDF stays link_not_a_video', async (t) => {
  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response(null, { status: 200, headers: { 'content-type': 'application/pdf' } }),
  );
  await assert.rejects(
    new DirectUrlExtractor().resolve(
      { pageUrl: 'https://cdn.example.test/n.pdf', strategy: 'direct-url' },
      {
        course: 'C',
        name: 'L3',
        kind: 'lecture',
        forceCapture: true,
      },
    ),
    (e) => e.code === 'link_not_a_video',
  );
});
