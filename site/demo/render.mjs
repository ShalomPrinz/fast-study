// Renders the demo in both languages into site/video/: an H.264 + AAC MP4 with the moov atom
// first, and a frame of it as the poster. `--posters` takes the posters alone from the MP4s as they are.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundle } from '@remotion/bundler';
import { ensureBrowser, renderMedia, selectComposition } from '@remotion/renderer';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(HERE, '..', 'video');
const LANGS = ['he', 'en'];
const POSTERS_ONLY = process.argv.includes('--posters');
// Seconds into the video: the finished lecture beside its summary PDF.
const POSTER_AT = '32';

fs.mkdirSync(OUT, { recursive: true });
// A Chrome already on the machine, e.g. REMOTION_BROWSER_EXECUTABLE=/path/to/chrome-headless-shell; unset, Remotion downloads its own.
const browserExecutable = process.env.REMOTION_BROWSER_EXECUTABLE || null;
let serveUrl;
if (!POSTERS_ONLY) {
  await ensureBrowser({ browserExecutable });
  serveUrl = await bundle({ entryPoint: path.join(HERE, 'src', 'index.jsx') });
}

for (const lang of LANGS) {
  const inputProps = { lang };
  const video = path.join(OUT, `demo-${lang}.mp4`);
  if (!POSTERS_ONLY) {
    const composition = await selectComposition({
      serveUrl,
      id: 'Demo',
      inputProps,
      browserExecutable,
    });
    const raw = path.join(OUT, `demo-${lang}.raw.mp4`);
    await renderMedia({
      composition,
      serveUrl,
      inputProps,
      browserExecutable,
      codec: 'h264',
      crf: 23,
      pixelFormat: 'yuv420p',
      colorSpace: 'bt709',
      imageFormat: 'jpeg',
      jpegQuality: 95,
      audioCodec: 'aac',
      audioBitrate: '128k',
      outputLocation: raw,
    });
    // A remux, no re-encode: the moov atom moves to the front so the page plays it while it loads.
    execFileSync('ffmpeg', [
      ...['-v', 'error', '-y', '-i', raw, '-c', 'copy', '-movflags', '+faststart', video],
    ]);
    fs.rmSync(raw);
  }
  const poster = path.join(OUT, `poster-${lang}.jpg`);
  execFileSync('ffmpeg', [
    ...['-v', 'error', '-y', '-ss', POSTER_AT, '-i', video, '-frames:v', '1', '-q:v', '3', poster],
  ]);
  console.log(`rendered ${POSTERS_ONLY ? '' : `demo-${lang}.mp4 and `}poster-${lang}.jpg`);
}
