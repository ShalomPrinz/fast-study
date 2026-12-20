// The shared extension → media table every probe routes on.
import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyFilename, filenameFromDisposition } from '../src/lib/fileMedia.js';

test('extension classification', () => {
  for (const name of ['a.mp4', 'a.MKV', 'a.mov', 'a.webm', 'a.m4v', 'a.avi'])
    assert.equal(classifyFilename(name), 'video', name);
  for (const name of ['handout.pdf', 'L1.zip', 'slides.pptx', 'notes', 'code.tar.gz', null])
    assert.equal(classifyFilename(name), null, String(name));
});

test('a malformed RFC 5987 escape falls back to the plain filename', () => {
  assert.equal(
    filenameFromDisposition(`attachment; filename*=UTF-8''%E0%A4%A; filename="L9.pdf"`),
    'L9.pdf',
  );
  assert.equal(filenameFromDisposition(`attachment; filename*=UTF-8''%`), null);
});

test('audio detection: a listed extension, else a listed audio mimetype for a nameless file', async () => {
  const { audioExt, withAudioExt, classifyFilename } = await import('../src/lib/fileMedia.js');
  assert.equal(audioExt('audio/mpeg', 'x'), 'mp3', 'a name with no extension takes the mimetype');
  assert.equal(
    audioExt('audio/mpeg', 'x.bin'),
    null,
    'a named non-audio extension is not overridden',
  );
  assert.equal(audioExt('audio/mpeg', null), 'mp3');
  assert.equal(audioExt('audio/mpeg', ''), 'mp3');
  assert.equal(audioExt('application/octet-stream', 'rec.M4A'), 'm4a');
  assert.equal(audioExt(undefined, 'a.opus'), 'opus');
  assert.equal(audioExt('audio/webm', null), 'weba');
  for (const ext of ['mp3', 'm4a', 'aac', 'wav', 'flac', 'ogg', 'opus', 'wma', 'weba'])
    assert.equal(audioExt(null, `a.${ext}`), ext);
  assert.equal(audioExt('audio/amr', 'a.amr'), null, 'unlisted audio is no source');
  assert.equal(audioExt(null, 'a.oga'), null);
  assert.equal(audioExt('application/pdf', 'a.pdf'), null);
  assert.equal(audioExt('video/mp4', 'a.mp4'), null);
  assert.equal(audioExt('video/webm', 'a.webm'), null, '.webm is video');
  assert.equal(audioExt(null, null), null);
  assert.equal(classifyFilename('a.flac'), 'audio');
  assert.equal(classifyFilename('a.mp4'), 'video');
  assert.equal(classifyFilename('a.pdf'), null);
  assert.equal(withAudioExt('rec', 'mp3'), 'rec.mp3');
  assert.equal(withAudioExt('rec.mp3', 'mp3'), 'rec.mp3');
  assert.equal(withAudioExt(null, 'ogg'), 'audio.ogg');
});
