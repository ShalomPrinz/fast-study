const assert = require('node:assert/strict');
const http = require('node:http');
const { afterEach, test } = require('node:test');

const { createKeepAwake } = require('../keepAwake');

const SECRET = 'launch-secret';
const IDLE = { in_flight: [], overview_running: [], runner: { running: false } };
// A lone step: in flight with the queue idle.
const RUNNING = { ...IDLE, in_flight: [{ course: 'c', lecture: 'l', step: 'audio' }] };
const cleanups = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function serve(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  return `http://127.0.0.1:${server.address().port}`;
}

/** Stub `database` and `backend`, and a `powerSaveBlocker` that tracks which ids are held. */
async function setup(options) {
  const world = {
    status: IDLE,
    code: 200,
    reads: 0,
    secrets: new Set(),
    streams: [],
    held: new Set(),
  };
  let nextId = 0;
  const blocker = {
    start(type) {
      assert.equal(type, 'prevent-app-suspension');
      world.held.add(nextId);
      return nextId++;
    },
    stop: (id) => assert.ok(world.held.delete(id), `stopped an id not held: ${id}`),
  };
  const database = await serve((req, res) => {
    assert.equal(req.url, '/events');
    world.secrets.add(req.headers['x-faststudy-secret']);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' }).write(': connected\n\n');
    world.streams.push(res);
  });
  const backend = await serve((req, res) => {
    assert.equal(req.url, '/status');
    world.secrets.add(req.headers['x-faststudy-secret']);
    world.reads += 1;
    res.writeHead(world.code).end(JSON.stringify(world.status));
  });
  world.ping = () => world.streams.at(-1).write('event: notify\ndata: {"topics":["runner"]}\n\n');
  world.keepAwake = createKeepAwake({
    blocker,
    secret: SECRET,
    log: () => {},
    retryMs: 20,
    ...options,
  });
  cleanups.push(() => world.keepAwake.stop());
  world.keepAwake.start({ database, backend });
  return world;
}

async function until(what, condition) {
  for (let i = 0; i < 400; i++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`never happened: ${what}`);
}

test('an idle backend never holds sleep off, however many pings arrive', async () => {
  const world = await setup();
  await until('first read', () => world.reads === 1);
  world.ping();
  await until('second read', () => world.reads === 2);
  assert.equal(world.held.size, 0);
  assert.deepEqual([...world.secrets], [SECRET]);
});

test('a run holds sleep off once, across its steps, and its end lets go', async () => {
  const world = await setup();
  world.status = RUNNING;
  await until('stream', () => world.streams.length === 1);
  world.ping();
  await until('held', () => world.held.size === 1);
  const reads = world.reads;
  world.ping();
  await until('re-read', () => world.reads > reads);
  assert.deepEqual([...world.held], [0]);
  world.status = IDLE;
  world.ping();
  await until('released', () => world.held.size === 0);
});

test('a course overview counts as work', async () => {
  const world = await setup();
  world.status = { ...IDLE, overview_running: ['c'] };
  await until('stream', () => world.streams.length === 1);
  world.ping();
  await until('held', () => world.held.size === 1);
});

test('a draining queue holds sleep off with nothing in flight', async () => {
  const world = await setup();
  world.status = { ...IDLE, runner: { running: true } };
  await until('stream', () => world.streams.length === 1);
  world.ping();
  await until('held', () => world.held.size === 1);
  world.status = IDLE;
  world.ping();
  await until('released', () => world.held.size === 0);
});

test('a run whose last ping was lost is let go by the recheck', async () => {
  const world = await setup({ recheckMs: 30 });
  world.status = RUNNING;
  await until('stream', () => world.streams.length === 1);
  world.ping();
  await until('held', () => world.held.size === 1);
  world.status = IDLE;
  await until('released', () => world.held.size === 0);
  const reads = world.reads;
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(world.reads, reads, 'an idle backend is not polled');
});

test('a dropped stream lets go, then the reconnect finds the run again', async () => {
  const world = await setup({ retryMs: 100 });
  world.status = RUNNING;
  await until('stream', () => world.streams.length === 1);
  world.ping();
  await until('held', () => world.held.size === 1);
  world.streams[0].destroy();
  await until('released', () => world.held.size === 0);
  await until('held again', () => world.held.size === 1);
  assert.equal(world.streams.length, 2);
});

test('a status that cannot be read lets go until one can', async () => {
  const world = await setup();
  world.status = RUNNING;
  await until('stream', () => world.streams.length === 1);
  world.ping();
  await until('held', () => world.held.size === 1);
  world.code = 500;
  world.ping();
  await until('released', () => world.held.size === 0);
  world.code = 200;
  await until('held again', () => world.held.size === 1);
});

test('stop lets go at once and nothing reconnects', async () => {
  const world = await setup();
  world.status = RUNNING;
  await until('stream', () => world.streams.length === 1);
  world.ping();
  await until('held', () => world.held.size === 1);
  world.ping();
  world.keepAwake.stop();
  assert.equal(world.held.size, 0);
  world.keepAwake.stop();
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(world.held.size, 0);
  assert.equal(world.streams.length, 1);
});
