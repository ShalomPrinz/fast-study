import { VIDEO_FILENAME } from '../config.js';
import { SKIP_HEADERS, probeContentLength } from '../services/probe.js';
import { toolPath } from '@faststudy/tools';
import { uploadVideo, openVideoStream, checkVideo } from '../services/database.js';
import {
  curlTransferArgs,
  autodlHeaderList,
  readAutodlRefusal,
  readAutodlHeaderRefusal,
} from '../services/autodl.js';

// Replays the captured headers (minus SKIP_HEADERS; docs/DOWNLOAD.md); an auto-proxied target gets only auto's file headers.
// `stream`: body to stdout, no retry flags (the runner retries the whole stream).
function buildCurlArgs(url, headers, tempDir, stream) {
  const args = [
    ...curlTransferArgs(url, tempDir, { stream }),
    '-L',
    '--compressed',
    '--silent',
    '--show-error',
    '--output',
    stream ? '-' : VIDEO_FILENAME,
  ];
  for (const h of headers ?? []) {
    if (SKIP_HEADERS.has(h.name.toLowerCase())) continue;
    args.push('-H', `${h.name}: ${h.value}`);
  }
  args.push(url);
  return args;
}

// Generic .mp4 capture. input: { url, headers }.
export const curl = {
  tool: 'curl',
  measure: 'file', // stat the lone video.mp4
  upload: uploadVideo,
  // Straight into the database's video PUT, no temp file; an auto target keeps a tiny dir for curl's header files only.
  streams: () => true,
  preflight: checkVideo,
  openStream: openVideoStream,
  probeSize: ({ url, headers }) =>
    probeContentLength(url, [...(headers ?? []), ...autodlHeaderList(url)]),
  refusal: (tempDir, { stream = false } = {}) =>
    stream ? readAutodlHeaderRefusal(tempDir) : readAutodlRefusal(tempDir, VIDEO_FILENAME),
  buildCommand: ({ url, headers }, tempDir, { stream = false } = {}) => ({
    command: toolPath('curl'),
    args: buildCurlArgs(url, headers, tempDir, stream),
  }),
};
