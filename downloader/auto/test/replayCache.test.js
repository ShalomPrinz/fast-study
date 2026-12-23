// The replay cache keys a cap by its download target, and hands it back only to the row that resolved it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveRecording, resolveYtDlp } from '../src/core/core.js';
import { cacheCap } from '../src/core/replayCache.js';

const video = (id) => ({
  strategy: 'youtube-playlist',
  url: `https://www.youtube.com/watch?v=${id}`,
});
const target = { course: 'Algo', name: 'Lecture 5', kind: 'lecture' };

test('a second recording saved under the same name is never served the first one', async () => {
  const [a] = await resolveYtDlp({ ...target, recording: video('a'), ref: 'row-a' });
  const [b] = await resolveYtDlp({ ...target, recording: video('b'), ref: 'row-b' });
  assert.equal(a.url, video('a').url);
  assert.equal(b.url, video('b').url);
  assert.equal(b.fromCache, false);
});

test('the same row replays its own cap', async () => {
  const args = { ...target, name: 'Lecture 6', recording: video('c'), ref: 'row-c' };
  await resolveYtDlp(args);
  const [again] = await resolveYtDlp(args);
  assert.equal(again.fromCache, true);
});

test("a zoom row replays its own split pair, and another row's is captured", async () => {
  const cap = (n) => ({ url: `https://zoom.test/${n}.mp4`, headers: [] });
  cacheCap('Algo', 'Lecture 7.1', 'lecture', 'video', cap(1), 'zoom-a');
  cacheCap('Algo', 'Lecture 7.2', 'lecture', 'video', cap(2), 'zoom-a');
  const recording = { strategy: 'zoom', pageUrl: 'https://zoom.us/rec/share/x' };
  const args = { ...target, name: 'Lecture 7', recording };
  const own = await resolveRecording(null, { ...args, ref: 'zoom-a' });
  assert.deepEqual(
    own.map((t) => t.name),
    ['Lecture 7.1', 'Lecture 7.2'],
  );
  // No page to capture with: reaching the capture is the proof that the other row's caps were not used.
  await assert.rejects(resolveRecording(null, { ...args, ref: 'zoom-b' }));
});
