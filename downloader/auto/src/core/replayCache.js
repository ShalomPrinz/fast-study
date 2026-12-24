// Session-scoped, in-memory replay cache: a capture is expensive (open the share, clear the
// passcode, sniff the .mp4), so each cap is kept under its FINAL download target for retries.

// Collision-safe key over the download target:
// course/lecture/kind pick the folder, `media` ('video'|'material'|'assignment') picks which file it becomes
function keyOf(course, lecture, kind, media) {
  return JSON.stringify([course, lecture, kind, media]);
}

const entries = new Map(); // key -> { cap, ref }

// Store the cap for one target.
// `cap` is {url, headers} (curl) or {url} (yt-dlp); `ref` is the discovery row that produced it.
export function cacheCap(course, lecture, kind, media, cap, ref) {
  entries.set(keyOf(course, lecture, kind, media), { cap, ref });
}

// Cached cap for one target, or null; a cap another row resolved under the same name is that row's
// recording, never this one's.
export function getCap(course, lecture, kind, media, ref) {
  const entry = entries.get(keyOf(course, lecture, kind, media));
  return entry && entry.ref === ref ? entry : null;
}

/**
 * One target's cap: the row's own cached one unless `forceCapture`, else what `make` builds, kept.
 * @param {{ course: string, name: string, kind: string, ref: string|null, forceCapture?: boolean }} target
 * @param {string} media
 * @param {() => object|Promise<object>} make
 * @returns {Promise<{ cap: object, fromCache: boolean }>}
 */
export async function replayOr({ course, name, kind, ref, forceCapture }, media, make) {
  const hit = forceCapture ? null : getCap(course, name, kind, media, ref);
  if (hit) return { cap: hit.cap, fromCache: true };
  const cap = await make();
  cacheCap(course, name, kind, media, cap, ref);
  return { cap, fromCache: false };
}
