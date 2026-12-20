const assert = require('node:assert/strict');
const { test } = require('node:test');

const { matchRoute } = require('../gateway/routes');

const LECTURE = '/courses/Calc%201/lectures/L1';

test('allowed routes map to their service and keep the encoded path', () => {
  assert.deepEqual(matchRoute('GET', '/database/health'), { key: 'database', path: '/health' });
  assert.deepEqual(matchRoute('GET', '/database/tree'), { key: 'database', path: '/tree' });
  assert.deepEqual(matchRoute('GET', `/database${LECTURE}/summary`), {
    key: 'database',
    path: `${LECTURE}/summary`,
  });
  assert.deepEqual(matchRoute('GET', `/database${LECTURE}/figures?kind=recitation`), {
    key: 'database',
    path: `${LECTURE}/figures?kind=recitation`,
  });
  for (const name of ['fig1.pdf', 'fig12.png', 'fig3.jpg', 'fig4.jpeg', 'fig5.gif']) {
    assert.ok(matchRoute('GET', `/database${LECTURE}/figures/${name}`), name);
  }
  assert.deepEqual(matchRoute('GET', `/database${LECTURE}/files/summary.pdf?kind=recitation`), {
    key: 'database',
    path: `${LECTURE}/files/summary.pdf?kind=recitation`,
  });
  assert.ok(matchRoute('GET', '/database/events'));
  assert.deepEqual(matchRoute('GET', '/backend/status'), { key: 'backend', path: '/status' });
  assert.ok(matchRoute('POST', `/backend${LECTURE}/pipeline`));
  assert.deepEqual(matchRoute('POST', '/downloader/download-url'), {
    key: 'downloadServer',
    path: '/download-url',
  });
  assert.deepEqual(matchRoute('GET', '/downloader/jobs'), {
    key: 'downloadServer',
    path: '/jobs',
  });
  assert.deepEqual(matchRoute('GET', '/downloader/events'), {
    key: 'downloadServer',
    path: '/events',
  });
});

test('a listed path under the wrong method is refused', () => {
  assert.equal(matchRoute('POST', '/database/tree'), null);
  assert.equal(matchRoute('DELETE', `/database${LECTURE}/summary`), null);
  assert.equal(matchRoute('GET', `/backend${LECTURE}/pipeline`), null);
  assert.equal(matchRoute('HEAD', '/database/health'), null);
});

test('unlisted paths and prefixes are refused', () => {
  for (const url of [
    '/database/settings',
    '/database/tree/',
    '//database/tree',
    '/autoDownloader/warmup',
    '/downloadServer/events',
    '/constructor/x',
    'http://x/database/tree',
    `/database${LECTURE}/figures/notes.txt`,
    `/database${LECTURE}/files/summary.md`,
    `/database${LECTURE}/files/video.mp4`,
    `/database${LECTURE}/files/summary.pdf/path`,
    `/database${LECTURE}/figures/fig1.pdf.exe`,
  ]) {
    assert.equal(matchRoute('GET', url), null, url);
  }
});

test('segments that decode to a separator, a dot segment or nothing are refused', () => {
  for (const c of [
    'a%2Fb',
    'a%5Cb',
    '..',
    '%2e%2e',
    '.',
    '%00',
    '%E0%A4%A',
    '',
    'C#x',
    'a"b',
    'א',
  ]) {
    assert.equal(matchRoute('GET', `/database/courses/${c}/lectures/L1/summary`), null, c);
  }
});

test('the upload routes stream, and only a materials upload takes a filename', () => {
  assert.deepEqual(matchRoute('PUT', `/database${LECTURE}/video?kind=recitation`), {
    key: 'database',
    path: `${LECTURE}/video?kind=recitation`,
    stream: true,
  });
  assert.deepEqual(
    matchRoute('POST', `/database${LECTURE}/materials?filename=a%20b.pdf&kind=recitation`),
    {
      key: 'database',
      path: `${LECTURE}/materials?filename=a%20b.pdf&kind=recitation`,
      stream: true,
    },
  );
  assert.ok(matchRoute('GET', `/database${LECTURE}/video/check`));
  assert.deepEqual(matchRoute('POST', '/database/notify'), { key: 'database', path: '/notify' });
  assert.ok(matchRoute('POST', `/backend${LECTURE}/video-arrived?kind=recitation`));
  for (const bad of [
    'source=x',
    'filename=a&filename=b',
    'filename=..',
    'filename=a%2Fb',
    'filename',
  ]) {
    assert.equal(matchRoute('POST', `/database${LECTURE}/materials?${bad}`), null, bad);
  }
  assert.equal(matchRoute('PUT', `/database${LECTURE}/video?filename=a.mp4`), null);
  assert.equal(matchRoute('PUT', `/database${LECTURE}/video?source=ref`), null);
});

test('only lecture routes take a query, and only kind=recitation', () => {
  assert.equal(matchRoute('GET', '/downloader/events?picker=1'), null);
  assert.equal(matchRoute('GET', '/database/tree?x=1'), null);
  assert.equal(matchRoute('GET', `/database${LECTURE}/summary?kind=lecture`), null);
  assert.equal(matchRoute('GET', `/database${LECTURE}/summary?kind=recitation&secret=x`), null);
  assert.ok(matchRoute('POST', `/backend${LECTURE}/pipeline?kind=recitation`));
});
