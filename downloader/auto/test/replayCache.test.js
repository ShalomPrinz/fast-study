// The replay cache keys a cap by its download target, and hands it back only to the row that resolved it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cacheCap } from '../src/core/replayCache.js';
import { YoutubePlaylistExtractor } from '../src/extractors/YoutubePlaylistExtractor.js';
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

test("a zoom row replays its own split pair, and another row's is captured", async () => {
  const cap = (n) => ({ url: `https://zoom.test/${n}.mp4`, headers: [] });
  cacheCap('Algo', 'Lecture 7.1', 'lecture', 'video', cap(1), 'zoom-a');
  cacheCap('Algo', 'Lecture 7.2', 'lecture', 'video', cap(2), 'zoom-a');
  const recording = { strategy: 'zoom', pageUrl: 'https://zoom.us/rec/share/x' };
  const request = { ...target, name: 'Lecture 7' };
  const own = await zoom.resolveOn(null, recording, { ...request, ref: 'zoom-a' });
  assert.deepEqual(
    own.map((t) => t.name),
    ['Lecture 7.1', 'Lecture 7.2'],
  );
  // No page to capture with: reaching the capture is the proof that the other row's caps were not used.
  await assert.rejects(zoom.resolveOn(null, recording, { ...request, ref: 'zoom-b' }));
});
