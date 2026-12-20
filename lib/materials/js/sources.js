// Browser-safe (no node:fs). A literal, not a JSON import, which needs `with { type: 'json' }` syntax
// the repo's parser rejects; sources.json is the copy Python reads, and the tests fail on drift.
/** Extension (no dot, lowercase) → mime, per kind of lecture source. */
export const SOURCE_VIDEO_MIME = Object.freeze({ mp4: 'video/mp4' });
export const SOURCE_AUDIO_MIME = Object.freeze({
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  wav: 'audio/wav',
  flac: 'audio/flac',
  ogg: 'audio/ogg',
  opus: 'audio/opus',
  wma: 'audio/x-ms-wma',
  weba: 'audio/webm',
});

export const SOURCE_VIDEO_EXTS = Object.freeze(Object.keys(SOURCE_VIDEO_MIME));
export const SOURCE_AUDIO_EXTS = Object.freeze(Object.keys(SOURCE_AUDIO_MIME));
/** Every extension a lecture source may have, video first. */
export const SOURCE_EXTS = Object.freeze([...SOURCE_VIDEO_EXTS, ...SOURCE_AUDIO_EXTS]);
