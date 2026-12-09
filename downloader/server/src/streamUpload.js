import { Transform, Readable } from 'node:stream';

// A streamed body may end cleanly only after an uncancelled exit 0 with no early answer; else the
// receiver must see a disconnect, since a clean EOF would keep a truncated file.
export function commitsUpload({ code, aborted = false, early = null }) {
  return code === 0 && !aborted && !early;
}

// A PUT whose body is what is written to `input`; `onBytes(n)` sees each chunk, `finish()` ends it, `abort()` drops it.
// `outcome` never rejects: `{ status, ok, body }` once answered (maybe before the body ends), or `{ error }`.
export function openPutStream(url, headers, { onBytes = () => {}, fetchImpl = fetch } = {}) {
  const ac = new AbortController();
  const input = new Transform({
    transform(chunk, _enc, cb) {
      onBytes(chunk.length);
      cb(null, chunk);
    },
  });
  input.on('error', () => {}); // a destroyed sink must not throw into the child's pipe
  const outcome = fetchImpl(url, {
    method: 'PUT',
    headers,
    body: Readable.toWeb(input),
    duplex: 'half', // required when a fetch body is a stream (undici)
    signal: ac.signal,
  }).then(
    async (res) => {
      let body = null;
      try {
        body = await res.json();
      } catch {}
      return { status: res.status, ok: res.ok, body };
    },
    // undici's message is a bare "fetch failed"; the cause (a reset, a refused connection) is the reason.
    (err) => ({ error: err.cause?.message ?? err.message }),
  );
  return {
    input,
    outcome,
    finish: () => input.end(),
    abort: () => {
      ac.abort();
      input.destroy();
    },
  };
}
