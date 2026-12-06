import fs from 'node:fs';
import path from 'node:path';
import { statePath } from '@faststudy/runtime';
import { EXTENSION_ID } from './config.js';
import { broadcastExtensionSeen } from './events.js';
import { emitError } from './progress.js';

// Whether the browser extension has ever reached this server: its first call is recorded durably in
// the state root, so the app can say "extension set up" without the user marking it by hand.

const seenFile = () => statePath('extension-seen.json');

let seenAt = null; // ISO string once seen
let loaded = false;

function load(file) {
  loaded = true;
  try {
    const at = JSON.parse(fs.readFileSync(file, 'utf8')).seenAt;
    if (typeof at === 'string') seenAt = at;
  } catch {}
}

export function getExtensionSeen(file = seenFile()) {
  if (!loaded) load(file);
  return seenAt ? { seen: true, seenAt } : { seen: false };
}

// Chrome sends Origin on the extension's POSTs but omits it on GETs; there it sends `Sec-Fetch-Site: none`
// with a cors fetch, which a web page cannot produce (its fetches read same-origin/same-site/cross-site).
export const isExtensionRequest = (req) =>
  req.get('origin') === `chrome-extension://${EXTENSION_ID}` ||
  (!req.get('origin') &&
    req.get('sec-fetch-site') === 'none' &&
    req.get('sec-fetch-mode') === 'cors');

// Records the first extension call: atomic write, in-memory fact kept if the write fails.
export function markExtensionSeen(file = seenFile(), now = new Date()) {
  if (getExtensionSeen(file).seen) return false;
  seenAt = now.toISOString();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify({ seenAt }));
    fs.renameSync(`${file}.tmp`, file);
  } catch (err) {
    emitError(`could not persist ${file}: ${err.message}`);
  }
  broadcastExtensionSeen({ seenAt });
  return true;
}

// Express middleware, after the secret check so only authorised calls count. GET /health is exempt
// from that check (requireSecret), so it is skipped here: anyone could send an extension-shaped one.
export function noteExtension(req, res, next) {
  const secretExempt = req.method === 'GET' && req.path === '/health';
  if (!secretExempt && isExtensionRequest(req)) markExtensionSeen();
  next();
}

// Test seam: forget the in-memory fact so the next read reloads from disk.
export function resetExtensionSeen() {
  seenAt = null;
  loaded = false;
}
