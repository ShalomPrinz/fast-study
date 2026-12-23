// The replay cache keys a cap by its download target, and hands it back only to the row that resolved it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cacheCap } from '../src/core/replayCache.js';
import { YoutubePlaylistExtractor } from '../src/extractors/YoutubePlaylistExtractor.js';
import { configureSessions } from '../src/browser/browserSession.js';
import { ZoomExtractor } from '../src/extractors/ZoomExtractor.js';

const video = (id) => ({
  strategy: 'youtube-playlist',
  url: `https://www.youtube.com/watch?v=${id}`,
});
const youtube = new YoutubePlaylistExtractor();
const zoom = new ZoomExtractor();
const target = { course: 'Algo', name: 'Lecture 5', kind: 'lecture' };

test('a second recording saved under the same name is never served the first one', async () => {
  const {
    targets: [a],
  } = await youtube.resolve(video('a'), { ...target, ref: 'row-a' });
  const {
    targets: [b],
  } = await youtube.resolve(video('b'), { ...target, ref: 'row-b' });
  assert.equal(a.url, video('a').url);
  assert.equal(b.url, video('b').url);
  assert.equal(b.fromCache, false);
});

test('the same row replays its own cap', async () => {
  const request = { ...target, name: 'Lecture 6', ref: 'row-c' };
  await youtube.resolve(video('c'), request);
  const {
    targets: [again],
  } = await youtube.resolve(video('c'), request);
  assert.equal(again.fromCache, true);
});

test("a zoom row replays its own split pair with no browser, and another row's is captured", async (t) => {
  let launches = 0;
  const launch = async () => {
    launches++;
    throw new Error('no browser in this test');
  };
  t.after(configureSessions({ zoom: { launch } }));
  const cap = (n) => ({ url: `https://zoom.test/${n}.mp4`, headers: [] });
  cacheCap('Algo', 'Lecture 7.1', 'lecture', 'video', cap(1), 'zoom-a');
  cacheCap('Algo', 'Lecture 7.2', 'lecture', 'video', cap(2), 'zoom-a');
  const recording = { strategy: 'zoom', pageUrl: 'https://zoom.us/rec/share/x' };
  const request = { ...target, name: 'Lecture 7' };
  const own = await zoom.resolve(recording, { ...request, ref: 'zoom-a' });
  assert.deepEqual(
    own.targets.map((target) => target.name),
    ['Lecture 7.1', 'Lecture 7.2'],
  );
  const half = { ...request, name: 'Lecture 7.2', only: true, ref: 'zoom-a' };
  assert.equal((await zoom.resolve(recording, half)).targets.length, 1);
  assert.equal(launches, 0);
  // Reaching for a browser is the proof that the other row's caps were not used.
  await assert.rejects(zoom.resolve(recording, { ...request, ref: 'zoom-b' }), /no browser/);
  assert.equal(launches, 1);
});
