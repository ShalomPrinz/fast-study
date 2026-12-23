import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { NO_WINDOW } from '@faststudy/tools';
import {
  registerDownload,
  deregisterDownload,
  makeStderrTail,
  emitLog,
  emitError,
  formatBytes,
  measureBytes,
} from '../progress.js';
import { commitsUpload } from '../streamUpload.js';
import { recordDownloadTiming } from '../services/timing.js';
import { onAutodl } from '../services/autodl.js';
import {
  setExpectedBytes,
  startJob,
  freezeJobBytes,
  finishJob,
  jobSignal,
  markStoring,
} from '../jobs.js';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'fast-study-dl-'));
}

function removeTempDir(dir) {
  if (!dir) return;
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {}
}

// Auth signature in a curl (--fail) / yt-dlp stderr tail: an HTTP 401/403 or a
// denied/expired-token phrasing means a replayed token went stale.
function isAuthError(message) {
  if (!message) return false;
  return (
    /\b40[13]\b/.test(message) ||
    /forbidden|unauthorized|access denied/i.test(message) ||
    /(expired|invalid|bad)[ -]?token|token (has )?expired/i.test(message)
  );
}

/**
 * A finished child's failure as `{ auth, message, code, params }`, or null for a clean exit. A
 * refusal from auto (`downloader.refusal`) is its own code; else the exit code and stderr tail. An
 * auth refusal after the re-resolve (`reresolved`) is `download_refused`: the token was fresh.
 */
export function exitFailure(tool, exitCode, detail, refusal, reresolved = false) {
  if (!refusal && exitCode === 0) return null;
  const auth = refusal ? refusal.status === 401 || refusal.status === 403 : isAuthError(detail);
  if (refusal?.code)
    return { auth, message: refusal.error, code: refusal.code, params: refusal.params };
  if (refusal) detail = refusal.error;
  const message = `exited with code ${exitCode}${detail ? `\n${detail}` : ''}`;
  const authCode = reresolved ? 'download_refused' : 'download_auth_failed';
  return {
    auth,
    message: auth
      ? `${reresolved ? 'refused on a fresh token' : 'authentication failed'}\n${message}`
      : message,
    code: auth ? authCode : 'download_tool_failed',
    params: { tool, exit_code: exitCode, detail: detail || null },
  };
}

// curl's exits for a transfer cut short (18 partial body, 52 empty reply, 56 recv failure); 7 is
// auto down, which a re-run can't fix.
const CUT_SHORT = new Set([18, 52, 56]);

// A streamed curl has no `--retry*` flags (a retry after output would resend into the same stdout), so
// the job redoes the whole stream this many times, this far apart; not for auto (docs/DOWNLOAD.md).
export const STREAM_RETRY = { max: 3, delayMs: 2000 };

/** The one recovery a failed run gets, or null: `{ step: 'rerun'|'reresolve'|'retry', next }`, `next` the following
 * run's flags; `retry` comes last, so an auth failure that can re-resolve does that (docs/JOBS.md). */
export function recovery(
  { fromCache, reresolve, rerun, reresolved = false, streaming = false, retries = 0 },
  url,
  exitCode,
  refusal,
  auth,
) {
  if (!rerun && onAutodl(url) && CUT_SHORT.has(exitCode) && !refusal)
    return { step: 'rerun', next: { fromCache, reresolve, rerun: true, reresolved, retries } };
  if (auth && fromCache && reresolve)
    return { step: 'reresolve', next: { rerun, reresolved: true, retries } };
  if (streaming && !onAutodl(url) && exitCode !== 0 && !refusal && retries < STREAM_RETRY.max)
    return {
      step: 'retry',
      next: { fromCache, reresolve, rerun, reresolved, retries: retries + 1 },
    };
  return null;
}

function cancelled(jobId, tool, tempDir) {
  removeTempDir(tempDir);
  emitLog(`🛑 ${tool} cancelled`);
  finishJob(jobId, 'cancelled');
}

// Source-agnostic runner (docs/DOWNLOAD.md, docs/JOBS.md); every exit path terminates `jobId`.
// A downloader with `streams(input)` true (and no `save`) pipes the child's stdout into the database PUT, no temp dir.
export async function runDownloadJob(
  downloader,
  input,
  {
    course,
    lecture,
    kind,
    jobId,
    fromCache = false,
    reresolve = null,
    rerun = false,
    reresolved = false,
    retries = 0,
    save = null,
    source = null,
    label = `${course}/${lecture}`,
  },
) {
  const signal = jobSignal(jobId);
  if (!signal) return; // a restart dropped the job during the retry wait: nothing to run against
  const streaming = !save && downloader.streams?.(input) === true;
  // An auto target keeps a dir only for curl's header files; the video still goes to stdout.
  const tempDir = streaming && !onAutodl(input.url) ? null : makeTempDir();
  const key = streaming ? `stream:${jobId}` : tempDir; // registerDownload's key
  let stream = null;
  let stopWatch = () => {};
  try {
    // Leading blank line is a TTY-only spacer for the in-place render. Under concurrently
    // stdout is a pipe where each newline gets its own `Downloader |` prefix.
    const spacer = process.stdout.isTTY ? '\n' : '';
    emitLog(
      `${spacer}📥 ${downloader.tool} ${streaming ? 'streaming to the database' : `downloading to temp: ${tempDir}`}`,
    );
    // Before any request to the source: a refused target never costs a download (every run, retries included).
    if (streaming && downloader.preflight) {
      const failure = await downloader.preflight(course, lecture, kind, downloader.tool, signal);
      if (signal?.aborted) {
        cancelled(jobId, downloader.tool, tempDir);
        return;
      }
      if (failure) {
        removeTempDir(tempDir);
        finishJob(jobId, 'error', failure.error, failure.code, failure.params);
        return;
      }
    }
    const bytes = await downloader.probeSize(input);
    emitLog(`📦 Expected size: ${bytes ? formatBytes(bytes) : 'unknown'}`);
    setExpectedBytes(jobId, bytes);
    if (signal?.aborted) {
      cancelled(jobId, downloader.tool, tempDir);
      return;
    }

    // `env` is a downloader's own additions to this process's environment, never a replacement:
    // yt-dlp needs ELECTRON_RUN_AS_NODE set on its spawn to accept the launcher as a JS runtime.
    const { command, args, env } = downloader.buildCommand(input, tempDir, { stream: streaming });
    const entry = {
      label,
      tempDir,
      measure: streaming ? 'stream' : downloader.measure,
      streamed: 0,
      expected: bytes,
      tool: downloader.tool,
      lastPercent: null,
      lastEmit: 0,
      emitted: false,
    };
    // The timing sample counts from the first byte on disk, so a wait in auto's gate or a proxy
    // queue is not charged to the transfer. Watched before the spawn so a fast child can't beat it.
    let firstByteAt = null;
    let watcher = null;
    stopWatch = () => {
      try {
        watcher?.close(); // on Windows an open watch holds the dir, so it must close before the rm
      } catch {}
      watcher = null;
    };
    if (streaming) {
      // Ending the body is the close handler's call, never the pipe's: only a clean exit commits it.
      stream = downloader.openStream(course, lecture, kind, downloader.tool, source, (n) => {
        entry.streamed += n;
        firstByteAt ??= Date.now();
      });
    } else {
      try {
        watcher = fs.watch(tempDir, () => {
          if (firstByteAt === null && measureBytes(entry) > 0) {
            firstByteAt = Date.now();
            stopWatch();
          }
        });
        watcher.on('error', stopWatch); // a watch failure costs only the sample
      } catch {}
    }
    // stdio ignore/ignore/pipe: child stays silent; stderr captured for error detail. A streamed
    // child's stdout is the video, piped to the database.
    const child = spawn(command, args, {
      cwd: tempDir ?? undefined,
      stdio: ['ignore', streaming ? 'pipe' : 'ignore', 'pipe'],
      env: { ...process.env, ...env },
      signal,
      ...NO_WINDOW,
    });
    const tail = makeStderrTail(child);
    // Only an early secret refusal or a dead connection ends the PUT before curl does; an unset root drains the body, then 409s.
    let streamFailure = null;
    let closed = false;
    let spawnFailed = false;
    if (stream) {
      child.stdout.pipe(stream.input, { end: false });
      stream.outcome.then((failure) => {
        if (failure && !closed) {
          streamFailure = failure;
          child.kill();
        }
      });
    }
    registerDownload(key, entry);
    startJob(jobId, entry); // the job reads bytes off the same entry the renderer polls

    child.on('error', (err) => {
      stopWatch();
      // An abort kills the child and surfaces here as an AbortError; `close` ends it as cancelled.
      if (signal?.aborted) return;
      spawnFailed = true;
      stream?.abort();
      deregisterDownload(key);
      emitError(`❌ ${downloader.tool} failed: ${err.message}`);
      finishJob(jobId, 'error', err.message, 'download_tool_spawn_failed', {
        tool: downloader.tool,
        detail: err.message,
      });
      removeTempDir(tempDir);
    });
    child.on('close', async (code) => {
      closed = true;
      // `error` already ended the job: a retry here would revive it for a tool that cannot start.
      if (spawnFailed) return;
      stopWatch();
      deregisterDownload(key);
      const finalBytes = freezeJobBytes(jobId); // last measurement before the upload deletes the temp dir
      if (stream && !commitsUpload({ code, aborted: signal?.aborted, early: streamFailure }))
        stream.abort(); // the database sees a disconnect and discards the partial, never a clean EOF
      // Killed by a cancel: whatever reached the temp dir is partial, so nothing is uploaded or timed.
      if (signal?.aborted) {
        cancelled(jobId, downloader.tool, tempDir);
        return;
      }
      if (streamFailure) {
        // The database's own coded refusal, not a download failure: no recovery applies.
        finishJob(jobId, 'error', streamFailure.error, streamFailure.code, streamFailure.params);
        removeTempDir(tempDir);
        return;
      }
      const refusal = (tempDir && downloader.refusal?.(tempDir, { stream: streaming })) || null;
      const failure = exitFailure(
        downloader.tool,
        code,
        code !== 0 ? tail() : '',
        refusal,
        reresolved,
      );
      if (failure) {
        removeTempDir(tempDir);

        // Moodle dropped mid-body or auto restarted: one re-run in a fresh temp dir, keeping
        // fromCache so a restarted auto's 401 still reaches the re-resolve. A cached cap's token
        // went stale: re-resolve it fresh and re-run the SAME job with fromCache:false.
        const next = recovery(
          { fromCache, reresolve, rerun, reresolved, streaming, retries },
          input.url,
          code,
          refusal,
          failure.auth,
        );
        if (next?.step === 'rerun') {
          emitError(`♻️  ${downloader.tool} cut short (exit ${code}) — fetching from auto again`);
          runDownloadJob(downloader, input, {
            course,
            lecture,
            kind,
            jobId,
            save,
            source,
            label,
            ...next.next,
          });
          return;
        }
        if (next?.step === 'retry') {
          // The PUT is already aborted (the database drops its partial); start over from byte 0.
          emitError(
            `♻️  ${downloader.tool} failed (exit ${code}) — retrying the stream (${next.next.retries}/${STREAM_RETRY.max})`,
          );
          try {
            await sleep(STREAM_RETRY.delayMs, null, { signal });
          } catch {
            cancelled(jobId, downloader.tool, null);
            return;
          }
          runDownloadJob(downloader, input, {
            course,
            lecture,
            kind,
            jobId,
            save,
            source,
            label,
            ...next.next,
          });
          return;
        }
        if (next?.step === 'reresolve') {
          emitError(`♻️  ${downloader.tool} auth failed on a cached token — re-capturing fresh`);
          const fresh = await reresolve(signal);
          if (signal?.aborted) {
            finishJob(jobId, 'cancelled');
            return;
          }
          if (fresh.failure) {
            const { error, code, params } = fresh.failure;
            finishJob(jobId, 'error', error, code, params);
            return;
          }
          runDownloadJob(fresh.downloader, fresh.input, {
            course,
            lecture,
            kind,
            jobId,
            save,
            source,
            label,
            ...next.next,
          });
          return;
        }

        // Non-auth error, a fresh-capture auth failure, or no re-resolve → finalize as-is.
        emitError(`❌ ${downloader.tool} failed: ${failure.message}`);
        finishJob(jobId, 'error', failure.message, failure.code, failure.params);
        return;
      }
      // Timing sample only after a clean exit — a truncated download is not a valid duration
      // No byte ever seen: the clock never started, and the spawn-to-exit wait is not a sample.
      // The backend rejects a zero duration, so a same-millisecond first byte and exit floors at 1 ms.
      if (firstByteAt !== null)
        recordDownloadTiming(
          downloader.timingTool ?? downloader.tool,
          finalBytes || bytes,
          Math.max(0.001, (Date.now() - firstByteAt) / 1000),
        );
      markStoring(jobId);
      if (stream) removeTempDir(tempDir); // an auto target's header files; any other upload removes its own dir
      // Not done at exit 0: the bytes are still a temp dir or a PUT body nobody else sees.
      // `done` only once the database has them; a streamed job is `storing` just for its rename.
      let uploadError;
      if (stream) {
        stream.finish();
        uploadError = await stream.outcome;
      } else {
        uploadError = save
          ? await save(tempDir, jobId)
          : await downloader.upload(tempDir, course, lecture, kind, downloader.tool, source, input);
      }
      if (uploadError)
        finishJob(jobId, 'error', uploadError.error, uploadError.code, uploadError.params);
      else finishJob(jobId, 'done');
    });
  } catch (err) {
    emitError(`❌ ${downloader.tool} failed: ${err.message}`);
    finishJob(jobId, 'error', err.message, 'download_failed', {
      tool: downloader.tool,
      detail: err.message,
    });
    stopWatch();
    stream?.abort();
    removeTempDir(tempDir);
  }
}
