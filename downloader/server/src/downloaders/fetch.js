import { MATERIAL_TEMP_FILENAME } from '../config.js';
import { probeContentLength } from '../services/probe.js';
import { uploadMaterial, uploadAssignmentFile } from '../services/database.js';
import { curlTransferArgs, autodlHeaderList, readAutodlRefusal } from '../services/autodl.js';

// No captured-header replay: the URL authenticates by its own query-string token, or is a file on
// auto. curlTransferArgs picks the failure, retry and stall flags per host.
export function buildFetchArgs(url, tempDir, output = MATERIAL_TEMP_FILENAME) {
  return [
    ...curlTransferArgs(url, tempDir),
    '-L',
    '--compressed',
    '--silent',
    '--show-error',
    '--output',
    output,
    url,
  ];
}

// Plain-URL file capture saved as the lecture's material. input: { url, filename? } — filename is the original name, for the database.
// measure 'dir' (not 'file', which stats VIDEO_FILENAME): beside this output the temp dir holds at
// most the header file for auto, which the sum leaves out.
export const fetchFile = {
  tool: 'fetch',
  measure: 'dir',
  // not uploadVideo: the material upload must not wipe derived artifacts
  upload: (tempDir, course, lecture, kind, tool, source, input) =>
    uploadMaterial(tempDir, course, lecture, kind, tool, source, input?.filename),
  probeSize: ({ url }) => probeContentLength(url, autodlHeaderList(url)),
  refusal: (tempDir) => readAutodlRefusal(tempDir, MATERIAL_TEMP_FILENAME),
  buildCommand: ({ url }, tempDir) => ({ command: 'curl', args: buildFetchArgs(url, tempDir) }),
};

// A `media: 'assignment'` target: fetched the same way, forwarded to the assignment-files route
// (the job's `lecture` is the assignment name). The backend is then asked to transcribe the file (services/backend.js).
export const fetchAssignment = {
  ...fetchFile,
  upload: (tempDir, course, assignment, _kind, tool, source, input) =>
    uploadAssignmentFile(tempDir, course, assignment, tool, source, input?.filename),
};
