// The popup's course reads: /courses keeps each course's resolved lectures_only, and
// /course-structure relays the database's live global mode, both against a stubbed fetch.
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

process.env.DATABASE_URL = 'http://db.invalid';
const { default: coursesRouter } = await import('../src/routes/courses.js');

const realFetch = globalThis.fetch;
let answers = {};
const seen = [];
globalThis.fetch = async (url, init) => {
  const u = String(url);
  if (!u.startsWith('http://db.invalid')) return realFetch(url, init);
  const path = u.slice('http://db.invalid'.length);
  seen.push(path);
  const [status, body] = answers[path] ?? [404, { error: 'unexpected' }];
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
};

const app = express().use(coursesRouter);
const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}`;
test.after(() => {
  globalThis.fetch = realFetch;
  server.closeAllConnections();
  server.close();
});
test.beforeEach(() => {
  answers = {};
  seen.length = 0;
});

test('/courses keeps lectures_only per course, names only', async () => {
  answers['/tree'] = [
    200,
    [
      {
        name: 'Calc',
        lectures_only: true,
        lectures: [{ name: 'L1', status: 'done' }],
        recitations: [],
      },
      { name: 'Algebra', lectures_only: false, lectures: [], recitations: [{ name: 'R1' }] },
    ],
  ];
  const res = await realFetch(`${base}/courses`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), [
    {
      name: 'Calc',
      lectures_only: true,
      lectures: ['L1'],
      recitations: [],
      lecturesWithContent: [],
      recitationsWithContent: [],
    },
    {
      name: 'Algebra',
      lectures_only: false,
      lectures: [],
      recitations: ['R1'],
      lecturesWithContent: [],
      recitationsWithContent: [],
    },
  ]);
});

test('/courses lists lectures and recitations holding a file a new video wipes', async () => {
  const none = { exists: false, size: null, mtime: null };
  const some = { exists: true, size: 5, mtime: 1 };
  const files = (over) => ({ 'video.mp4': none, 'summary.md': none, ...over });
  answers['/tree'] = [
    200,
    [
      {
        name: 'Calc',
        lectures_only: false,
        lectures: [
          { name: 'Summed', files: files({ 'summary.md': some }), materials: [] },
          { name: 'MatOnly', files: files(), materials: [{ name: 'material.pdf' }] },
          { name: 'Empty', files: files(), materials: [] },
        ],
        recitations: [
          { name: 'R1', files: files({ 'summary.md': some }), materials: [] },
          { name: 'R2', files: files(), materials: [] },
        ],
      },
    ],
  ];
  const [course] = await (await realFetch(`${base}/courses`)).json();
  assert.deepEqual(course.lectures, ['Summed', 'MatOnly', 'Empty']);
  assert.deepEqual(course.lecturesWithContent, ['Summed']);
  assert.deepEqual(course.recitationsWithContent, ['R1']);
});

test('/course-structure relays the live global mode', async () => {
  answers['/course_structure'] = [200, { course_structure: 'lectures_all' }];
  const res = await realFetch(`${base}/course-structure`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { course_structure: 'lectures_all' });
  assert.deepEqual(seen, ['/course_structure']);
});

test('/course-structure answers 500 when the database refuses', async () => {
  answers['/course_structure'] = [503, { error: 'down' }];
  const res = await realFetch(`${base}/course-structure`);
  assert.equal(res.status, 500);
});

test('/courses counts a lecture holding only a source audio as having content', async () => {
  const none = { exists: false, size: null, mtime: null };
  answers['/tree'] = [
    200,
    [
      {
        name: 'Calc',
        lectures: [
          {
            name: 'A',
            files: { 'video.mp4': none },
            sourceAudio: 'source_audio.mp3',
            materials: [],
          },
          {
            name: 'B',
            files: { 'video.mp4': none },
            sourceAudio: null,
            sourceIsAudio: true,
            materials: [],
          },
        ],
        recitations: [{ name: 'R', files: {}, sourceAudio: 'source_audio.m4a', materials: [] }],
      },
    ],
  ];
  const [course] = await (await realFetch(`${base}/courses`)).json();
  assert.deepEqual(course.lecturesWithContent, ['A']);
  assert.deepEqual(course.recitationsWithContent, ['R']);
});
