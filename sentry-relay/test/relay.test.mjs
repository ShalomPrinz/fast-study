import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, it } from 'node:test';

import worker, { verifySignature } from '../src/index.js';

const SECRET = 'test-client-secret';
const env = {
  SENTRY_CLIENT_SECRET: SECRET,
  GITHUB_TOKEN: 'gh-token',
  GITHUB_REPO: 'ShalomPrinz/fast-study',
  GITHUB_WORKFLOW: 'sentry-autofix.yml',
  GITHUB_REF: 'sentry-autofix-runner',
  SENTRY_PROJECT: 'faststudy',
};

const sign = (body, secret = SECRET) => createHmac('sha256', secret).update(body).digest('hex');

const issueBody = (slug = 'faststudy', action = 'created', substatus = 'new') =>
  JSON.stringify({
    action,
    data: {
      issue: {
        id: '1234567890',
        shortId: 'FASTSTUDY-1A',
        substatus,
        title: "TypeError: Cannot read properties of undefined (reading 'x')",
        culprit: 'frontend/src/app.tsx in render',
        level: 'error',
        web_url: 'https://prinz.sentry.io/issues/1234567890/',
        project: { slug },
      },
    },
  });

function request(body, { signature = sign(body), resource = 'issue', method = 'POST' } = {}) {
  return new Request('https://relay.example.workers.dev/', {
    method,
    headers: { 'sentry-hook-signature': signature, 'sentry-hook-resource': resource },
    body: method === 'POST' ? body : undefined,
  });
}

// Waits for waitUntil work, as the Workers runtime would.
async function run(req) {
  const pending = [];
  const res = await worker.fetch(req, env, { waitUntil: (p) => pending.push(p) });
  await Promise.all(pending);
  return res;
}

describe('verifySignature', () => {
  it('accepts the hex HMAC-SHA256 of the raw body', async () => {
    const body = issueBody();
    assert.equal(await verifySignature(body, sign(body), SECRET), true);
  });

  it('rejects a signature made with another secret', async () => {
    const body = issueBody();
    assert.equal(await verifySignature(body, sign(body, 'other'), SECRET), false);
  });

  it('rejects a body changed after signing', async () => {
    const body = issueBody();
    assert.equal(await verifySignature(body + ' ', sign(body), SECRET), false);
  });

  it('rejects a missing or malformed header', async () => {
    const body = issueBody();
    assert.equal(await verifySignature(body, null, SECRET), false);
    assert.equal(await verifySignature(body, 'zz', SECRET), false);
  });

  it('rejects everything when no secret is configured', async () => {
    const body = issueBody();
    assert.equal(await verifySignature(body, sign(body), undefined), false);
  });
});

describe('fetch handler', () => {
  let calls;
  const realFetch = globalThis.fetch;

  beforeEach(() => {
    calls = [];
    globalThis.fetch = async (url, init) => {
      calls.push({ url, init });
      return new Response(null, { status: 204 });
    };
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it('dispatches the auto-fix workflow on the runner branch for a new faststudy issue', async () => {
    const res = await run(request(issueBody()));
    assert.equal(res.status, 202);
    assert.equal(calls.length, 1);
    assert.equal(
      calls[0].url,
      'https://api.github.com/repos/ShalomPrinz/fast-study/actions/workflows/sentry-autofix.yml/dispatches',
    );
    assert.equal(calls[0].init.headers.Authorization, 'Bearer gh-token');
    assert.deepEqual(JSON.parse(calls[0].init.body), {
      ref: 'sentry-autofix-runner',
      inputs: { short_id: 'FASTSTUDY-1A', issue_id: '1234567890', trigger: 'created' },
    });
  });

  it('dispatches a regressed faststudy issue as a regression', async () => {
    const res = await run(request(issueBody('faststudy', 'unresolved', 'regressed')));
    assert.equal(res.status, 202);
    assert.equal(calls.length, 1);
    assert.equal(JSON.parse(calls[0].init.body).inputs.trigger, 'regressed');
  });

  it('refuses a bad signature without calling GitHub', async () => {
    const res = await run(request(issueBody(), { signature: sign('other') }));
    assert.equal(res.status, 401);
    assert.equal(calls.length, 0);
  });

  it('ignores another project, another action, a manual unresolve and another resource', async () => {
    for (const req of [
      request(issueBody('other-project')),
      request(issueBody('faststudy', 'resolved')),
      request(issueBody('faststudy', 'unresolved', 'ongoing')),
      request(issueBody(), { resource: 'installation' }),
    ]) {
      assert.equal((await run(req)).status, 200);
    }
    assert.equal(calls.length, 0);
  });

  it('refuses anything but POST', async () => {
    const res = await run(request('', { method: 'GET' }));
    assert.equal(res.status, 405);
  });
});
