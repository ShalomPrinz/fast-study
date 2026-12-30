const http = require('node:http');

const STATUS_TIMEOUT_MS = 10_000;

/** Holds off the OS's automatic sleep while the backend reports work running or queued, and only then
 *  (docs/BOOT.md#keeping-the-computer-awake). `blocker` is Electron's `powerSaveBlocker`. */
function createKeepAwake({ blocker, secret, log, retryMs = 5_000, recheckMs = 300_000 }) {
  const headers = { 'X-FastStudy-Secret': secret };
  // The current connection; replaced on every connect, so a dropped one's late answer changes nothing.
  let watch = null;
  let blockId = null;

  function hold(on) {
    if (on === (blockId !== null)) return;
    if (on) {
      // Not `prevent-display-sleep`: the screen may still turn off.
      blockId = blocker.start('prevent-app-suspension');
    } else {
      blocker.stop(blockId);
      blockId = null;
    }
    log(on ? 'work is running: automatic sleep held off' : 'automatic sleep allowed');
  }

  /** Let go and watch nothing until the next `start`. Synchronous and idempotent, for every exit path. */
  function stop() {
    clearTimeout(watch?.timer);
    watch?.abort.abort();
    watch = null;
    hold(false);
  }

  /** Follow the database's `/events` and re-read the backend's `/status` on each ping. */
  function start(urls) {
    stop();
    const own = { abort: new AbortController(), timer: null, reading: false, again: false };
    watch = own;

    // Whatever broke, what runs is unknown now, so the hold goes before the reconnect.
    const lost = (reason) => {
      if (watch !== own) return;
      log(`lost track of running work (${reason}), retrying`);
      stop();
      watch = { abort: own.abort, timer: setTimeout(() => start(urls), retryMs) };
    };

    const read = async () => {
      // A ping landing mid-read may postdate the answer, so it asks for one more.
      own.again = true;
      if (own.reading) return;
      own.reading = true;
      clearTimeout(own.timer);
      try {
        while (own.again) {
          own.again = false;
          const response = await fetch(`${urls.backend}/status`, {
            headers,
            signal: AbortSignal.any([own.abort.signal, AbortSignal.timeout(STATUS_TIMEOUT_MS)]),
          });
          if (!response.ok) throw new Error(`/status answered ${response.status}`);
          const status = await response.json();
          if (watch !== own) return;
          // `runner.running` covers the gap between queued lectures, where nothing is in flight.
          const { in_flight, overview_running, runner } = status;
          hold(runner.running || in_flight.length > 0 || overview_running.length > 0);
        }
      } catch (error) {
        return lost(error.message);
      } finally {
        own.reading = false;
      }
      // Polled only while held: a notify may be lost, and a lost last one would hold sleep off for good.
      if (blockId !== null) own.timer = setTimeout(read, recheckMs);
    };

    // Not `fetch`, whose idle-body timeout would drop a quiet stream every five minutes.
    http
      .get(`${urls.database}/events`, { headers, signal: own.abort.signal }, (response) => {
        if (response.statusCode !== 200) {
          response.resume();
          return lost(`/events answered ${response.statusCode}`);
        }
        // The stream opens with a comment, so the first read needs no call of its own.
        response.on('data', read);
        response.on('close', () => lost('/events closed'));
      })
      .on('error', (error) => lost(error.message));
  }

  return { start, stop };
}

module.exports = { createKeepAwake };
