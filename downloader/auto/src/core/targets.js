// The wire object `/resolve` hands to server/ for one download. `tool` names the server/ downloader
// that can fetch it: `curl` replays captured headers (none for a plain file), `ytdlp` resolves a
// page's real stream itself (YouTube, a Drive or direct video), `fetch` takes a plain URL.

/**
 * One resolved cap as a `/resolve` target. `headers` rides only with curl (nothing else replays
 * them) and stays the `[{name, value}]` array server/'s curl iterates — the same shape the
 * extension's webRequest capture has. `fromCache` tells server/ whether an auth failure is
 * worth re-resolving.
 * @param {{ name: string, cap: { url: string, headers?: Array<{name: string, value: string}> },
 *           tool: 'curl'|'fetch'|'ytdlp', fromCache: boolean }} args
 */
export function toTarget({ name, cap, tool, fromCache }) {
  return {
    name,
    tool,
    url: cap.url,
    ...(tool === 'curl' ? { headers: cap.headers ?? [] } : {}),
    // A proxied cap is an id in auto's memory, which a restart forgets: always worth a re-resolve.
    fromCache: Boolean(fromCache || cap.proxied),
  };
}

/**
 * An audio file as a target: a plain curl fetch whose `filename` (with its extension) rides to server/,
 * which hands it to the database as the lecture's source audio — an assignment file's shape.
 */
export function audioTarget({ name, cap, fromCache, filename }) {
  return { ...toTarget({ name, cap, tool: 'curl', fromCache }), filename };
}
