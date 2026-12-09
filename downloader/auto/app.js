// First of all: pulls FASTSTUDY_TOKEN_KEY out of the env before Sentry or any child can inherit it.
import './src/auth/tokenKey.js';
// Then: Sentry has to init before the rest of the app loads.
import './instrument.js';
import * as Sentry from '@sentry/node';
import express from 'express';
import cors from 'cors';
import { ALLOWED_ORIGINS, AUTODL_PORT } from './src/lib/config.js';
import { UnsupportedError, failureOf, networkTags } from './src/lib/errors.js';
import { serve, requireSecret } from '@faststudy/runtime';
import { checkTools } from '@faststudy/tools';
import { startProxyDetection } from './src/lib/proxy.js';
import { closeAllSessions } from './src/browser/browserSession.js';
import { closeChallenge } from './src/moodle/challenge.js';
import {
  sendUnsupported,
  handleConfig,
  handleSiteProbe,
  handleAuthStatus,
  handleAuthEvents,
  handleAuthConnect,
  handleAuthComplete,
  handleAuthDisconnect,
  handleBrowserPrereq,
  handleWarmup,
  handleList,
  handleCourses,
  handleCourseCheck,
  handleListExpand,
  handleResolve,
  handleZoomPasscode,
  handleClose,
  handleWindowShow,
  handleMoodleFileHead,
  handleMoodleFile,
  send,
} from './src/http/server.js';

const app = express();
// cors handles the OPTIONS preflight for the allowed origins; no manual short-circuit.
app.use(
  cors({
    origin: ALLOWED_ORIGINS,
    methods: ['GET', 'POST', 'OPTIONS'],
    // A pinned allowedHeaders list is exhaustive: without X-FastStudy-Secret named here the
    // preflight strips it and every call fails as a CORS error rather than an auth one.
    allowedHeaders: ['Content-Type', 'X-FastStudy-Secret'],
  }),
);
// After cors, which answers the preflight itself, so no OPTIONS ever reaches the guard.
app.use(requireSecret);
app.use(express.json()); // an empty body parses to req.body = {}

// Probed once at boot, never per request; a tool installed later is seen next launch.
// /tools awaits it so the answer is never unsettled, while /health stays instant.
const toolProbe = checkTools(['yt-dlp']);

// Pure liveness, what the launcher waits on before opening the window.
app.get('/health', (req, res) => res.json({ status: 'ok' }));
// The boot probe, which the frontend reads once after the window opens to warn about broken tools.
app.get('/tools', async (req, res) => res.json({ tools: await toolProbe }));

app.get('/prereqs/browser', handleBrowserPrereq);
app.post('/warmup', handleWarmup);
app.post('/config', handleConfig);
app.post('/site/probe', handleSiteProbe);
app.get('/auth/status', handleAuthStatus);
app.get('/auth/events', handleAuthEvents);
app.post('/auth/connect', handleAuthConnect);
app.post('/auth/complete', handleAuthComplete);
app.post('/auth/disconnect', handleAuthDisconnect);
app.get('/courses', handleCourses);
app.post('/courses/check', handleCourseCheck);
app.post('/list', handleList);
app.post('/list/expand', handleListExpand);
app.post('/resolve', handleResolve);
app.post('/zoom/passcode', handleZoomPasscode);
app.post('/window/show', handleWindowShow);
app.post('/close', handleClose);
// HEAD first: express would otherwise answer it with the GET handler, a full turn of the lock.
app.head('/moodle/file/:id', handleMoodleFileHead);
app.get('/moodle/file/:id', handleMoodleFile);

// Tags a network failure's event (proxy, route) before Sentry captures it; adds no capture of its own.
app.use((err, req, res, next) => {
  const tags = networkTags(err);
  if (tags) Sentry.getIsolationScope().setTags(tags);
  next(err);
});

// Captures a 5xx-bound error, then hands it on unchanged to the backstop below; a no-op without a DSN.
Sentry.setupExpressErrorHandler(app);

// Centralized error backstop: Express 5 forwards async-handler rejections here.
// A rethrown UnsupportedError maps to 422; anything else to 500, carrying its own code when it
// has one and `internal_error` when it does not.
app.use((err, req, res, _next) => {
  console.error(err?.stack ?? String(err));
  if (err instanceof UnsupportedError) return sendUnsupported(res, err);
  send(res, 500, failureOf(err));
});

// Close every session, the challenge window (and the managed Xvfb) on shutdown so no browser or
// virtual display is orphaned.
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    Promise.allSettled([closeAllSessions(), closeChallenge()]).finally(() => process.exit(0));
  });
}

startProxyDetection();

toolProbe.then((status) => {
  // A probe answers 'ok' or a {code, state, params} record; the boot line wants its state.
  for (const [name, probe] of Object.entries(status)) {
    if (probe !== 'ok')
      console.error(`❌ ${name} is ${probe.state} — playlist expansion will fail`);
  }
});

serve(app, AUTODL_PORT, (port) => {
  console.log(`\n==========================================`);
  console.log(`🤖 Auto-downloader listening on port ${port}`);
  console.log(`🌐 CORS origins: ${ALLOWED_ORIGINS.join(', ')}`);
  console.log(`==========================================\n`);
});
