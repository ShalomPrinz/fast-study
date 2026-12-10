// The pure halves of the section-run engine: the driver's status → outcome mapping, the registry's
// one-run-per-section rule, and the queue loop itself. `createRun` registers without driving and
// `drive` takes its trigger, so nothing here touches auto/ or the network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cancelRun, createRun, drive, listRuns, outcomeFor, startRun } from '../src/runs.js';
import { createJob, finishJob, jobSignal } from '../src/jobs.js';

test('a 2xx queues the target', () => {
  assert.deepEqual(outcomeFor(200), { disposition: 'queued' });
});

test('401 abandons the run for a reconnect, 409 parks it', () => {
  assert.deepEqual(outcomeFor(401), { status: 'reconnect' });
  assert.deepEqual(outcomeFor(409), { status: 'paused' });
});

test('422 records the row unsupported and the queue continues', () => {
  assert.deepEqual(outcomeFor(422), { disposition: 'unsupported' });
});

// Everything auto/ has no contract for — a 500, a 502, or status 0 (unreachable) — is one row's
// failure, never the run's.
test('any other status fails just that target', () => {
  for (const status of [0, 400, 500, 502]) {
    assert.deepEqual(outcomeFor(status), { disposition: 'queue-failed' });
  }
});

const target = (name, disposition) => ({ ref: `r-${name}`, name, kind: 'lecture', disposition });

test('only a caller-decided disposition survives; the rest start pending', () => {
  const run = createRun({
    sectionId: 'c:video:pending',
    course: 'c',
    targets: [
      target('a', 'skipped'),
      target('b', 'unsupported'),
      target('c', 'queued'),
      target('d'),
    ],
  });
  assert.deepEqual(
    run.targets.map((t) => t.disposition),
    ['skipped', 'unsupported', 'pending', 'pending'],
  );
  assert.deepEqual(
    { at: run.at, total: run.total, status: run.status },
    {
      at: 0,
      total: 4,
      status: 'running',
    },
  );
});

test('a second run for the same section replaces the first outright', () => {
  const first = createRun({ sectionId: 'c:video:S', course: 'c', targets: [target('a')] });
  const second = createRun({ sectionId: 'c:video:S', course: 'c', targets: [target('b')] });

  const forSection = listRuns().filter((r) => r.sectionId === 'c:video:S');
  assert.equal(forSection.length, 1);
  assert.equal(forSection[0].id, second.id);
  assert.notEqual(second.id, first.id);
});

// Two tabs on the same course (or one that missed a ping) must not put two drivers on one section.
// All-decided targets keep `startRun`'s driver off the network.
test('a submit for a section already active joins the run in flight', () => {
  const decided = [target('a', 'skipped')];
  const first = createRun({ sectionId: 'c:video:join', course: 'c', targets: decided });
  assert.equal(startRun({ sectionId: 'c:video:join', course: 'c', targets: decided }), first.id);

  first.status = 'paused';
  assert.equal(startRun({ sectionId: 'c:video:join', course: 'c', targets: decided }), first.id);
  assert.equal(listRuns().filter((r) => r.sectionId === 'c:video:join').length, 1);
});

test('a submit for a section whose run ended starts a fresh one', () => {
  const decided = [target('a', 'skipped')];
  for (const status of ['done', 'reconnect', 'cancelled']) {
    const previous = createRun({ sectionId: 'c:video:over', course: 'c', targets: decided });
    previous.status = status;
    const id = startRun({ sectionId: 'c:video:over', course: 'c', targets: decided });
    assert.notEqual(id, previous.id);
  }
});

const answers =
  (byName) =>
  async ({ name }) => {
    const answer = byName[name];
    if (answer instanceof Error) throw answer;
    return answer;
  };

// A non-conforming 2xx body from auto (say `targets` that isn't an array) throws inside the
// trigger. That must cost the row, not wedge the section at `running` forever.
test('a throw while triggering fails just that target', async () => {
  const run = createRun({
    sectionId: 'c:video:throw',
    course: 'c',
    targets: [target('a'), target('b'), target('c')],
  });
  await drive(
    run,
    0,
    answers({
      a: { status: 200, body: { media: 'video' } },
      b: new TypeError('body.targets.map is not a function'),
      c: { status: 200, body: {} },
    }),
  );
  assert.deepEqual(
    run.targets.map((t) => t.disposition),
    ['queued', 'queue-failed', 'queued'],
  );
  assert.deepEqual({ status: run.status, at: run.at }, { status: 'done', at: 3 });
});

test('captchaSolved lands on the one row whose capture waited, never on the run', async () => {
  const run = createRun({
    sectionId: 'c:video:captcha',
    course: 'c',
    targets: [target('a'), target('b')],
  });
  await drive(
    run,
    0,
    answers({
      a: { status: 200, body: { media: 'video', captchaSolved: true } },
      b: { status: 200, body: { media: 'video' } },
    }),
  );
  assert.equal(run.targets[0].captchaSolved, true);
  assert.equal('captchaSolved' in run.targets[1], false);
  assert.equal('captchaSolved' in run, false);
});

// The pre-decided rows are advanced past in one step, so `at` still lands on the total.
test('a captcha left unsolved fails the Moodle rows after it unsent; the others still run', async () => {
  const row = (name, moodle) => ({ ...target(name), ...(moodle && { moodle: true }) });
  const run = createRun({
    sectionId: 'c:video:unsolved',
    course: 'c',
    targets: [row('a', true), row('b', true), row('zoom'), row('c', true)],
  });
  const sent = [];
  await drive(run, 0, async ({ name }) => {
    sent.push(name);
    if (name === 'a')
      return { status: 503, body: { error: 'unsolved', code: 'site_captcha_timeout', params: {} } };
    return { status: 200, body: { media: 'video', jobIds: [] } };
  });
  assert.deepEqual(sent, ['a', 'zoom']);
  assert.deepEqual(
    run.targets.map((t) => [t.name, t.disposition, t.code]),
    [
      ['a', 'queue-failed', 'site_captcha_timeout'],
      ['b', 'queue-failed', 'site_captcha_timeout'],
      ['zoom', 'queued', undefined],
      ['c', 'queue-failed', 'site_captcha_timeout'],
    ],
  );
  assert.equal(run.status, 'done');
});

test('a Moodle upstream error marks its row only; the run goes on and the next row runs', async () => {
  const row = (name) => ({ ...target(name), moodle: true });
  const run = createRun({
    sectionId: 'c:video:upstream',
    course: 'c',
    targets: [row('a'), row('b')],
  });
  const sent = [];
  await drive(run, 0, async ({ name }) => {
    sent.push(name);
    if (name === 'a')
      return {
        status: 503,
        body: { error: 'gateway', code: 'moodle_upstream_error', params: { detail: 'HTTP 502' } },
      };
    return { status: 200, body: { media: 'video', jobIds: [] } };
  });
  assert.deepEqual(sent, ['a', 'b']);
  assert.deepEqual(
    run.targets.map((t) => [t.name, t.disposition, t.code]),
    [
      ['a', 'queue-failed', 'moodle_upstream_error'],
      ['b', 'queued', undefined],
    ],
  );
  assert.equal(run.status, 'done');
});

test('a resume after an unsolved captcha sends the Moodle rows still pending', async () => {
  const row = (name, moodle) => ({ ...target(name), ...(moodle && { moodle: true }) });
  const run = createRun({
    sectionId: 'c:video:unsolved-resume',
    course: 'c',
    targets: [row('a', true), row('zoom'), row('b', true)],
  });
  const sent = [];
  const trigger = async ({ name }) => {
    sent.push(name);
    if (name === 'a')
      return { status: 503, body: { error: 'unsolved', code: 'site_captcha_timeout', params: {} } };
    if (name === 'zoom' && sent.length === 2) return { status: 409, body: { reason: 'missing' } };
    return { status: 200, body: { media: 'video', jobIds: [] } };
  };
  await drive(run, 0, trigger);
  assert.equal(run.status, 'paused');
  await drive(run, run.paused.index, trigger);
  assert.deepEqual(sent, ['a', 'zoom', 'zoom', 'b']);
  assert.deepEqual(
    run.targets.map((t) => [t.name, t.disposition, t.code]),
    [
      ['a', 'queue-failed', 'site_captcha_timeout'],
      ['zoom', 'queued', undefined],
      ['b', 'queued', undefined],
    ],
  );
  assert.equal('captchaTimedOut' in JSON.parse(JSON.stringify(run)), false);
});

test('a fully pre-decided section completes without triggering anything', async () => {
  const run = createRun({
    sectionId: 'c:video:alldone',
    course: 'c',
    targets: ['a', 'b', 'c'].map((n) => target(n, 'skipped')),
  });
  await drive(run, 0, () => assert.fail('a decided target must never be triggered'));
  assert.deepEqual({ status: run.status, at: run.at }, { status: 'done', at: 3 });
});

test('a different section keeps its own run', () => {
  createRun({ sectionId: 'c:video:one', course: 'c', targets: [target('a')] });
  createRun({ sectionId: 'c:video:two', course: 'c', targets: [target('b')] });
  const ids = listRuns()
    .filter((r) => r.sectionId.startsWith('c:video:'))
    .map((r) => r.sectionId);
  assert.ok(ids.includes('c:video:one') && ids.includes('c:video:two'));
});

// Nobody pressed a button for a run's rows, so each one queues at auto's Moodle lock.
test('a run triggers every row as a waiting call', async () => {
  const run = createRun({ sectionId: 'c:video:wait', course: 'c', targets: [target('a')] });
  const seen = [];
  await drive(run, 0, async (args) => {
    seen.push(args.wait);
    return { status: 200, body: {} };
  });
  assert.deepEqual(seen, [true]);
});

// A row can sit in auto's Moodle queue for minutes; cancelling the run must abandon it there.
test('cancelling a run aborts the row it is waiting on, and the run triggers nothing more', async () => {
  const run = createRun({
    sectionId: 'c:video:cancel',
    course: 'c',
    targets: [target('a'), target('b')],
  });
  const triggered = [];
  const driving = drive(run, 0, ({ name, signal }) => {
    triggered.push(name);
    return new Promise((resolve) =>
      signal.addEventListener('abort', () => resolve({ status: 0, body: null })),
    );
  });
  await new Promise((r) => setImmediate(r));
  assert.equal(cancelRun(run.id), null);
  await driving;
  assert.deepEqual(triggered, ['a']);
  assert.equal(run.status, 'cancelled');
});

// Jobs an earlier row started keep downloading (or waiting at auto's lock) unless the cancel stops them.
test('cancelling a run aborts every live job its rows started, and never a finished one', async () => {
  const run = createRun({
    sectionId: 'c:video:jobs',
    course: 'c',
    targets: [target('a'), target('b'), target('c')],
  });
  const job = (name) => createJob({ course: 'c', lecture: name, kind: 'lecture', tool: 'curl' });
  const started = { a: [job('a.1'), job('a.2')], b: [job('b')] };
  const driving = drive(run, 0, ({ name, signal }) => {
    if (started[name]) return Promise.resolve({ status: 200, body: { jobIds: started[name] } });
    return new Promise((resolve) =>
      signal.addEventListener('abort', () => resolve({ status: 0, body: null })),
    );
  });
  await new Promise((r) => setImmediate(r));
  finishJob(started.b[0], 'done');
  assert.equal(cancelRun(run.id), null);
  await driving;

  assert.deepEqual(
    [...started.a, ...started.b].map((id) => jobSignal(id).aborted),
    [true, true, false],
  );
  assert.ok(!('jobIds' in JSON.parse(JSON.stringify(run))), 'job ids stay off the wire');
});

const courseRun = (id, targets) => ({ sectionId: id, course: 'c', targets, scope: 'course' });
const refusal = (code) => ({ status: 422, body: { error: 'no', code, params: {} } });

test('a course run appends new refs while active; a section run drops them', () => {
  const run = createRun(courseRun('c:course:append', [target('a', 'skipped')]));
  const first = run.id;
  assert.equal(run.scope, 'course');
  const again = startRun(
    courseRun('c:course:append', [target('a'), target('b', 'skipped'), target('b'), target('c')]),
  );
  assert.equal(again, first);
  assert.deepEqual(
    run.targets.map((t) => t.ref),
    ['r-a', 'r-b', 'r-c'],
  );
  assert.equal(run.total, 3);

  run.status = 'paused';
  startRun(courseRun('c:course:append', [target('d', 'skipped')]));
  assert.equal(run.total, 4);

  const sectionRun = createRun({
    sectionId: 'c:video:nodrop',
    course: 'c',
    targets: [target('a', 'skipped')],
  });
  startRun({ sectionId: 'c:video:nodrop', course: 'c', targets: [target('x', 'skipped')] });
  assert.equal(sectionRun.total, 1);
});

test('the driver reaches targets appended while it runs', async () => {
  const run = createRun({ ...courseRun('c:course:live', [target('a'), target('b')]) });
  const sent = [];
  await drive(run, 0, async ({ name }) => {
    sent.push(name);
    if (name === 'a') startRun(courseRun('c:course:live', [target('c')]));
    return { status: 200, body: { media: 'video', jobIds: [] } };
  });
  assert.deepEqual(sent, ['a', 'b', 'c']);
  assert.deepEqual(
    { status: run.status, at: run.at, total: run.total },
    { status: 'done', at: 3, total: 3 },
  );
});

test('a course run skips the ref on each of the six codes, and only those', async () => {
  const codes = [
    'link_not_a_video',
    'expand_unsupported_host',
    'recording_strategy_unsupported',
    'drive_link_malformed',
    'link_dead',
    'drive_not_shared',
  ];
  const names = [...codes, 'other_code'];
  const run = createRun(
    courseRun(
      'c:course:skip',
      names.map((n) => target(n)),
    ),
  );
  const skipped = [];
  await drive(
    run,
    0,
    async ({ name }) => refusal(name),
    async (course, refs) => skipped.push([course, refs]),
  );
  assert.deepEqual(
    skipped,
    codes.map((c) => ['c', [`r-${c}`]]),
  );
  assert.ok(run.targets.every((t) => t.disposition === 'unsupported'));
});

test('a section run never auto-skips, and a 422 without a code does not either', async () => {
  const section = createRun({
    sectionId: 'c:video:noskip',
    course: 'c',
    targets: [target('a')],
  });
  const course = createRun(courseRun('c:course:nocode', [target('b')]));
  const skipped = [];
  const skip = async (...args) => skipped.push(args);
  await drive(section, 0, async () => refusal('link_dead'), skip);
  await drive(course, 0, async () => ({ status: 422, body: null }), skip);
  assert.deepEqual(skipped, []);
});

test('a failed skip write is logged and the run carries on', async () => {
  const run = createRun(courseRun('c:course:skipfail', [target('a'), target('b')]));
  const sent = [];
  await drive(
    run,
    0,
    async ({ name }) => {
      sent.push(name);
      return name === 'a' ? refusal('link_dead') : { status: 200, body: { media: 'video' } };
    },
    async () => {
      throw new Error('database down');
    },
  );
  assert.deepEqual(sent, ['a', 'b']);
  assert.deepEqual(
    run.targets.map((t) => t.disposition),
    ['unsupported', 'queued'],
  );
  assert.equal(run.status, 'done');
});

test('a target carrying `unsupported` is recorded unsent with its code and params', async () => {
  const unsupported = { code: 'material_type_unsupported', params: { file: 'a.zip', ext: 'zip' } };
  const run = createRun({
    sectionId: 'c:material:unsup',
    course: 'c',
    targets: [{ ...target('a'), media: 'material', unsupported }, target('b')],
  });
  const sent = [];
  await drive(run, 0, async ({ name }) => {
    sent.push(name);
    return { status: 200, body: { media: 'video', jobIds: [] } };
  });
  assert.deepEqual(sent, ['b']);
  assert.deepEqual(
    {
      d: run.targets[0].disposition,
      ...unsupported,
      ...{ code: run.targets[0].code, params: run.targets[0].params },
    },
    { d: 'unsupported', ...unsupported },
  );
});

test("a 422 from resolve records auto's code and params on the row", async () => {
  const run = createRun({ sectionId: 'c:material:r422', course: 'c', targets: [target('a')] });
  const params = { file: 'a.zip', ext: 'zip' };
  await drive(run, 0, async () => ({
    status: 422,
    body: { status: 'unsupported', code: 'material_type_unsupported', params },
  }));
  assert.deepEqual(
    [run.targets[0].disposition, run.targets[0].code, run.targets[0].params],
    ['unsupported', 'material_type_unsupported', params],
  );
});
