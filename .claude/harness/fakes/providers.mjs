// The fake Groq + Gemini, on one port. Both SDKs reach it for real — the provider table's
// base_url is the only thing the shim rewrites — so every request the services build, and every
// error they parse, is the real SDK's. POST /control switches a provider into a failure mode — for
// every call, one lecture's, or the next N — so quota and outage flows need no real quota.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assignmentDoc, describeCall, partsOf, promptHeads } from './assignment-calls.mjs';
import {
  boxReply,
  boxesHead,
  figureLines,
  figureSources,
  isBoxCall,
  placeFigures,
} from './figure-calls.mjs';
import { createRules } from './provider-rules.mjs';
import { summaryHeads, summaryPrompt } from './summary-calls.mjs';

// The harness's own copy, not the repo's: everything a run reads or writes lives under one root.
const FIXTURES = path.join(process.env.HARNESS_DIR, 'fixtures');
// The port it bound, which the upload URLs it hands out carry; set once listening.
let PORT;

const TRANSCRIPT = fs
  .readFileSync(path.join(FIXTURES, 'transcript.txt'), 'utf8')
  .split(/\n\s*\n/)
  .filter(Boolean);
const SUMMARY = fs.readFileSync(path.join(FIXTURES, 'summary.md'), 'utf8');

const INSTRUCTIONS = fileURLToPath(
  new URL('../../../backend/assets/instructions', import.meta.url),
);
const HEADS = promptHeads(INSTRUCTIONS, (file) => fs.readFileSync(file, 'utf8'));
const SUMMARY_HEADS = summaryHeads(INSTRUCTIONS, (file) => fs.readFileSync(file, 'utf8'));
const BOXES_HEAD = boxesHead(INSTRUCTIONS, (file) => fs.readFileSync(file, 'utf8'));
const ASSIGNMENT_DOCS = {
  intuition: fs.readFileSync(path.join(FIXTURES, 'assignment-intuition.md'), 'utf8'),
  solution: fs.readFileSync(path.join(FIXTURES, 'assignment-solution.md'), 'utf8'),
};
// Each assignment-doc request as `{doc, files, summaries}`, in order.
let assignmentCalls = [];
// The prompt of each summary request, in order.
let summaryPrompts = [];
// The model of each generateContent call, in order, whatever it answered.
let generateModels = [];

const rules = createRules();
const { mode, hits } = rules;

// Each provider's calls a 'slow' hit is holding, as the callbacks that answer them early.
const held = { groq: new Set(), gemini: new Set() };

// The failure this request gets among the modes its route honours, or 'ok'. The shim stamps the
// lecture a pipeline step or an overview works on; a 'slow' hit is waited out here and answers 'ok'.
async function failure(provider, req, honoured, model = null) {
  const { hit, ms } = rules.take(provider, req.headers['x-harness-lecture'], honoured, model);
  if (hit === 'slow') {
    await new Promise((resolve) => {
      const release = () => {
        clearTimeout(timer);
        held[provider].delete(release);
        resolve();
      };
      const timer = setTimeout(release, ms);
      held[provider].add(release);
    });
  }
  return hit === 'slow' ? 'ok' : hit;
}

let chunk = 0;
let uploads = 0;
let startedUploads = 0;
// Each file the backend sent Gemini, as finalized: its declared mime type and the bytes received.
// `pending` holds the mime type a started upload declared until its bytes arrive.
let uploaded = [];
const pending = new Map();

function json(res, status, body, headers = {}) {
  const payload = Buffer.from(JSON.stringify(body), 'utf8');
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': payload.length,
    ...headers,
  });
  res.end(payload);
}

// A verbose_json reply; the segment's midpoint (1.5 s) lies in every chunk's own share under the shim's
// 8 s chunks overlapping by 2 s, so the backend's overlap trim keeps one line per chunk.
function transcription(res, line) {
  const segments = line ? [{ id: 0, start: 1, end: 2, text: line }] : [];
  return json(res, 200, { text: line, segments });
}

function readBody(req) {
  return new Promise((resolve) => {
    const parts = [];
    req.on('data', (part) => parts.push(part));
    req.on('end', () => resolve(Buffer.concat(parts)));
  });
}

// Groq's 429: the backend reads the wait only from the `retry-after` header (decimal seconds), never the body.
function groqRateLimit(res) {
  json(
    res,
    429,
    {
      error: {
        message:
          'Rate limit reached for model `whisper-large-v3` in organization `org_hunt` on ' +
          'seconds of audio per hour (ASH). Please try again in 12m30s.',
        type: 'rate_limit_exceeded',
        code: 'rate_limit_exceeded',
      },
    },
    { 'retry-after': '750' },
  );
}

// Gemini's 429: the SDK error carries this body through, and llm_client digs the QuotaFailure and
// RetryInfo details out of it to build the message the lecture view shows.
// The 503 the google-genai SDK raises as ServerError when a model is overloaded.
function geminiOverloaded(res) {
  json(res, 503, {
    error: {
      code: 503,
      status: 'UNAVAILABLE',
      message: 'The model is overloaded. Please try again later.',
    },
  });
}

// The 504 the SDK raises when Gemini's own deadline passes.
function geminiTimeout(res) {
  json(res, 504, {
    error: { code: 504, status: 'DEADLINE_EXCEEDED', message: 'The request timed out.' },
  });
}

function geminiRateLimit(res, perMinute = false) {
  json(res, 429, {
    error: {
      code: 429,
      status: 'RESOURCE_EXHAUSTED',
      message: 'You exceeded your current quota, please check your plan and billing details.',
      details: [
        {
          '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
          violations: [
            {
              quotaMetric: 'generativelanguage.googleapis.com/generate_content_free_tier_requests',
              quotaId: perMinute
                ? 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier'
                : 'GenerateRequestsPerDayPerProjectPerModel-FreeTier',
              quotaValue: '50',
            },
          ],
        },
        {
          '@type': 'type.googleapis.com/google.rpc.RetryInfo',
          retryDelay: perMinute ? '30s' : '41s',
        },
      ],
    },
  });
}

// What real Gemini answers a key it does not know: 400, not 401, with the reason in ErrorInfo.
function geminiKeyInvalid(res) {
  const message = 'API key not valid. Please pass a valid API key.';
  json(res, 400, {
    error: {
      code: 400,
      message,
      status: 'INVALID_ARGUMENT',
      details: [
        {
          '@type': 'type.googleapis.com/google.rpc.ErrorInfo',
          reason: 'API_KEY_INVALID',
          domain: 'googleapis.com',
          metadata: { service: 'generativelanguage.googleapis.com' },
        },
        { '@type': 'type.googleapis.com/google.rpc.LocalizedMessage', locale: 'en-US', message },
      ],
    },
  });
}

async function handle(req, res) {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const route = url.pathname;

  if (route === '/control') {
    const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
    try {
      rules.control(body);
    } catch (error) {
      return json(res, 400, { error: error.message });
    }
    if (body.reset) {
      chunk = 0; // the transcript restarts at its first paragraph
      uploaded = [];
      assignmentCalls = [];
      summaryPrompts = [];
      generateModels = [];
    }
    // A new rule for a provider ends its held calls, so a test lifts a hold the moment it is done.
    for (const provider of ['groq', 'gemini']) {
      if (body.reset || body[provider] !== undefined)
        for (const release of held[provider]) release();
    }
    return json(res, 200, { mode });
  }
  if (route === '/health') return json(res, 200, { status: 'ok', mode });
  if (route === '/hits') return json(res, 200, { ...hits });
  if (route === '/uploads') return json(res, 200, { uploads: uploaded });
  if (route === '/generate-models') return json(res, 200, { models: generateModels });
  if (route === '/assignment-calls') return json(res, 200, { calls: assignmentCalls });
  if (route === '/summary-prompts') return json(res, 200, { prompts: summaryPrompts });

  // A key containing `bad` is rejected the way each real provider rejects one — Groq 401, Gemini
  // 400 API_KEY_INVALID — so the settings screen's rejected-key path is drivable by typing one.
  const key = `${req.headers.authorization ?? ''} ${req.headers['x-goog-api-key'] ?? ''} ${url.searchParams.get('key') ?? ''}`;
  if (key.includes('bad')) {
    await readBody(req);
    if (route.startsWith('/gemini/')) return geminiKeyInvalid(res);
    return json(res, 401, { error: { code: 401, message: 'fake: invalid API key' } });
  }

  // Groq: the key probe lists models, transcription takes the multipart chunk ffmpeg produced.
  if (route.endsWith('/openai/v1/models')) {
    if ((await failure('groq', req, ['500'])) !== 'ok')
      return json(res, 500, { error: { message: 'fake groq is down' } });
    return json(res, 200, { object: 'list', data: [{ id: 'whisper-large-v3', object: 'model' }] });
  }
  if (route.endsWith('/openai/v1/audio/transcriptions')) {
    await readBody(req);
    const fail = await failure('groq', req, ['429', '500', 'empty', 'slow']);
    if (fail === '429') return groqRateLimit(res);
    if (fail === '500') return json(res, 500, { error: { message: 'fake groq is down' } });
    if (fail === 'empty') return transcription(res, '');
    const line = TRANSCRIPT[chunk++ % TRANSCRIPT.length];
    return transcription(res, line);
  }

  // Gemini: models for the probe, generateContent for both summarize and the course overview,
  // and the resumable Files API they upload through. A rejected key is rejected on every route,
  // so the first thing the backend sends is what fails, as with a real bad key.
  if (route.startsWith('/gemini/')) {
    if ((await failure('gemini', req, ['invalidkey'])) !== 'ok') {
      await readBody(req);
      return geminiKeyInvalid(res);
    }
  }
  if (route.endsWith('/v1beta/models') && req.method === 'GET') {
    if ((await failure('gemini', req, ['500'])) !== 'ok')
      return json(res, 500, { error: { message: 'fake gemini is down' } });
    return json(res, 200, { models: [{ name: 'models/harness-fake' }] });
  }
  if (route.includes('/upload/') && route.endsWith('/files')) {
    const bytes = await readBody(req);
    const uploadId = url.searchParams.get('upload_id');
    if (uploadId) {
      uploads += 1;
      const declared = pending.get(uploadId);
      pending.delete(uploadId);
      const mimeType = declared?.mimeType ?? 'application/pdf';
      uploaded.push({ mimeType, size: bytes.length, lecture: declared?.lecture ?? null });
      // `x-goog-upload-status: final` is what the SDK reads to decide the upload finished; without
      // it every upload fails as "Upload status is not finalized" however good the body is.
      return json(
        res,
        200,
        {
          file: {
            name: `files/hunt-${uploads}`,
            uri: `http://127.0.0.1:${PORT}/gemini/v1beta/files/hunt-${uploads}`,
            mimeType,
            sizeBytes: String(bytes.length),
            state: 'ACTIVE',
          },
        },
        { 'x-goog-upload-status': 'final' },
      );
    }
    startedUploads += 1;
    pending.set(String(startedUploads), {
      mimeType: req.headers['x-goog-upload-header-content-type'],
      lecture: req.headers['x-harness-lecture'] ?? null,
    });
    return json(
      res,
      200,
      {},
      {
        'x-goog-upload-url': `http://127.0.0.1:${PORT}${route}?upload_id=${startedUploads}`,
        'x-goog-upload-status': 'active',
      },
    );
  }
  if (route.includes('/v1beta/files/')) {
    const name = route.slice(route.lastIndexOf('/') + 1);
    if (req.method === 'DELETE') return json(res, 200, {});
    return json(res, 200, {
      name: `files/${name}`,
      uri: `http://127.0.0.1:${PORT}${route}`,
      mimeType: 'application/pdf',
      state: 'ACTIVE',
    });
  }
  if (route.includes('/v1beta/models/') && route.endsWith(':generateContent')) {
    const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
    const parts = partsOf(body);
    const doc = assignmentDoc(parts, HEADS);
    const model = /\/models\/([^/:]+):generateContent$/.exec(route)?.[1] ?? null;
    generateModels.push(model);
    const fail = await failure(
      'gemini',
      req,
      ['429', '429min', '503', '504', 'reset', '500', 'empty', 'slow'],
      model,
    );
    if (fail === 'reset') return req.socket.destroy();
    if (fail === '503') return geminiOverloaded(res);
    if (fail === '504') return geminiTimeout(res);
    if (fail === '429') return geminiRateLimit(res);
    if (fail === '429min') return geminiRateLimit(res, true);
    if (fail === '500')
      return json(res, 500, { error: { code: 500, message: 'fake gemini is down' } });
    if (doc) assignmentCalls.push(describeCall(doc, parts));
    const prompt = summaryPrompt(parts, SUMMARY_HEADS);
    if (prompt) summaryPrompts.push(prompt);
    // Summary figures: a labelled FILE/PICTURE summary call links the attached materials, the box call boxes them.
    const sources = doc ? null : figureSources(parts);
    const answer =
      fail === 'empty'
        ? ''
        : doc
          ? ASSIGNMENT_DOCS[doc]
          : isBoxCall(parts, BOXES_HEAD)
            ? boxReply(parts)
            : sources
              ? placeFigures(SUMMARY, figureLines(sources))
              : SUMMARY;
    return json(res, 200, {
      candidates: [
        { content: { role: 'model', parts: [{ text: answer }] }, finishReason: 'STOP', index: 0 },
      ],
      usageMetadata: { promptTokenCount: 1200, candidatesTokenCount: 800, totalTokenCount: 2000 },
      modelVersion: 'harness-fake',
    });
  }

  // Where a seeded or uploaded drive_url.txt points: following it lands here, never off the machine.
  if (route.startsWith('/drive/view/')) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(
      '<!doctype html><meta charset="utf-8"><p>harness: fake Drive file. Nothing was uploaded.',
    );
  }

  // The Drive consent URL the faked settings flow hands the UI; opening it explains itself.
  if (route === '/drive/consent') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(
      '<!doctype html><meta charset="utf-8"><p>harness: fake Drive consent. Nothing was signed in.',
    );
  }

  return json(res, 404, { error: { message: `fake provider has no route for ${route}` } });
}

const server = http
  .createServer((req, res) => {
    handle(req, res).catch((error) => json(res, 500, { error: { message: String(error) } }));
  })
  .listen(Number(process.env.FASTSTUDY_PORT ?? 0), '127.0.0.1', () => {
    PORT = server.address().port;
    console.log(`FASTSTUDY_PORT=${PORT}`);
  });
