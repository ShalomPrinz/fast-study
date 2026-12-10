// `POST /download-section` target validation: a malformed `unsupported` is a 400 before any run starts.
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import runsRouter from '../src/routes/runs.js';

test('unsupported must be {code: string, params?: plain object}', async () => {
  const app = express();
  app.use(express.json());
  app.use(runsRouter);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const send = (unsupported) =>
    fetch(`${base}/download-section`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sectionId: 'c:material:bad-unsupported',
        course: 'c',
        targets: [{ ref: 'r', name: 'a', kind: 'lecture', unsupported }],
      }),
    });
  try {
    for (const unsupported of [
      { code: 'x', params: null },
      { code: 'x', params: [] },
      { code: 'x', params: ['a'] },
      { code: 'x', params: 'text' },
      { code: 7 },
      null,
    ]) {
      const res = await send(unsupported);
      assert.equal(res.status, 400, JSON.stringify(unsupported));
      const body = await res.json();
      assert.equal(body.code, 'invalid_request');
      assert.equal(body.params.field, 'unsupported');
    }
  } finally {
    server.close();
  }
});
