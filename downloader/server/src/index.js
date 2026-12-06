// First: Sentry has to init before the rest of the app loads.
import './instrument.js';
import * as Sentry from '@sentry/node';
import express from 'express';
import cors from 'cors';
import { PORT, DATABASE_URL, EXTENSION_ID, FRONTEND_URL } from './config.js';
import { emitError } from './progress.js';
import { serve, requireSecret, corsOrigins } from '@faststudy/runtime';
import { checkTools } from '@faststudy/tools';
import { seedYtdlp, updateYtdlp } from './services/ytdlpUpdate.js';
import coursesRouter from './routes/courses.js';
import probeRouter from './routes/probe.js';
import downloadRouter from './routes/download.js';
import downloadItemRouter from './routes/downloadItem.js';
import jobsRouter from './routes/jobs.js';
import runsRouter from './routes/runs.js';
import pdfRouter from './routes/pdf.js';
import configRouter from './routes/config.js';
import extensionRouter from './routes/extension.js';
import { noteExtension } from './extensionSeen.js';
import generalFolderRouter from './routes/generalFolder.js';

const app = express();

app.use(
  cors({
    // 'app://bundle' is frozen with no trailing slash (see the root CLAUDE.md); dev also allows any
    // localhost port. The extension's <all_urls> host permission already exempts its calls from CORS,
    // so its pinned origin is listed only as a backstop should that permission ever narrow.
    origin: corsOrigins([`chrome-extension://${EXTENSION_ID}`, FRONTEND_URL, 'app://bundle']),
    methods: ['GET', 'POST', 'OPTIONS'],
    // A pinned allowedHeaders list is exhaustive: without X-FastStudy-Secret named here the
    // preflight strips it and every call fails as a CORS error rather than an auth one.
    allowedHeaders: ['Content-Type', 'X-FastStudy-Secret'],
  }),
);
// After cors, which answers the preflight itself, so no OPTIONS ever reaches the guard.
app.use(requireSecret);
app.use(noteExtension);
// JSON for probe/download; /upload-pdf parses its own raw body per-route.
app.use(express.json({ limit: '5mb' }));

// Synchronous and before the probe: the copy it seeds is what toolPath resolves to from here on,
// so /tools reports on the same binary this run's downloads spawn.
seedYtdlp();

// Probed once at boot, never per request; a tool installed later is seen next launch.
// /tools awaits it so the answer is never unsettled, while /health stays instant.
const toolProbe = checkTools(['yt-dlp', 'curl']);

// Pure liveness, what the launcher waits on before opening the window.
app.get('/health', (req, res) => res.json({ status: 'ok' }));
// The boot probe, which the frontend reads once after the window opens to warn about broken tools.
app.get('/tools', async (req, res) => res.json({ tools: await toolProbe }));

app.use(coursesRouter);
app.use(probeRouter);
app.use(downloadRouter);
app.use(downloadItemRouter);
app.use(jobsRouter);
app.use(runsRouter);
app.use(pdfRouter);
app.use(configRouter);
app.use(generalFolderRouter);
app.use(extensionRouter);

// Captures a 5xx-bound error, then hands it on unchanged to the handler below; a no-op without a DSN.
Sentry.setupExpressErrorHandler(app);

// The unused `_next` is load-bearing: express identifies error handlers by arity.
app.use((err, req, res, _next) => {
  emitError(err?.stack ?? String(err));
  const error = err?.message ?? 'Server error';
  res.status(500).json({ error, code: 'internal_error', params: { detail: error } });
});

toolProbe.then((status) => {
  // A probe answers 'ok' or a {code, state, params} record; the boot line wants its state.
  for (const [name, probe] of Object.entries(status)) {
    if (probe !== 'ok')
      console.error(`❌ ${name} is ${probe.state} — the downloads that need it will fail`);
  }
  // Fire-and-forget, but only after the probe: `-U` swaps the exe in place, and a probe landing in
  // that window would pin /tools at `yt-dlp: missing` for the whole session.
  updateYtdlp();
});

serve(app, PORT, (port) => {
  console.log(`\n==========================================`);
  console.log(`🎧 Downloader listening on port ${port}`);
  console.log(`📁 DATABASE_URL: ${DATABASE_URL}`);
  console.log(`==========================================\n`);
});
