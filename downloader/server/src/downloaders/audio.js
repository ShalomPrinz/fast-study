import { curl } from './curl.js';
import { VIDEO_FILENAME } from '../config.js';
import { fetchFile, buildFetchArgs } from './fetch.js';
import { readAutodlRefusal } from '../services/autodl.js';
import { checkAudio, openAudioStream, uploadAudio } from '../services/database.js';

// The two audio-source downloaders, built per target because the database picks the disk name from the
// `ext` (no dot) of the original file. Timing is the video's (`download:curl`), so the fetch one names `timingTool`.

// A pasted/direct/Drive audio link: curl's header replay, streamed into the audio PUT; unstreamed, curl's `video.mp4` is what is PUT.
export function audioCurl(ext) {
  return {
    ...curl,
    preflight: (course, lecture, kind, tool, signal) =>
      checkAudio(course, lecture, kind, ext, tool, signal),
    openStream: (course, lecture, kind, tool, source, onBytes) =>
      openAudioStream(course, lecture, kind, ext, tool, source, onBytes),
    upload: (tempDir, course, lecture, kind, tool, source) =>
      uploadAudio(tempDir, VIDEO_FILENAME, course, lecture, kind, ext, tool, source),
  };
}

// A Moodle audio resource on auto's `/moodle/file/<id>`: fetched to `audio.<ext>`, then PUT as the source.
export function audioFetch(ext) {
  const file = `audio.${ext}`;
  return {
    ...fetchFile,
    timingTool: 'curl',
    upload: (tempDir, course, lecture, kind, tool, source) =>
      uploadAudio(tempDir, file, course, lecture, kind, ext, tool, source),
    refusal: (tempDir) => readAutodlRefusal(tempDir, file),
    buildCommand: ({ url }, tempDir) => ({
      command: 'curl',
      args: buildFetchArgs(url, tempDir, file),
    }),
  };
}
