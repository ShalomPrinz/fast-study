// What a pruned copy drops; stage.mjs prunes with it and extension-version.mjs asks what ships.

// Dev-only weight that would otherwise ride along in the downloader trees and the extension.
const SKIP = new Set(['test', 'docs', 'CLAUDE.md', 'README.md', '.gitignore', 'package-lock.json']);
// Source maps and type declarations, dropped everywhere — `@sentry/*` alone is ~40MB per service.
export const SKIP_EXT = /\.(map|d\.[cm]?ts)$/;

/** Whether a pruned tree drops `rel`, a path relative to its root. */
export const pruned = (rel) => SKIP_EXT.test(rel) || SKIP.has(rel);

// Inside a staged node_modules: markdown (but never a license or notice file, whose text the installer must carry) and playwright-core's trace viewer, recorder and report UIs (`lib/vite`), none of which the app loads.
const MODULE_SKIP = /(^|\/)playwright-core\/lib\/vite$|\.md$/;
const NOTICE = /(^|\/)(licen[cs]e|copying|notice)[^/]*$/i;

/** Whether a pruned node_modules drops `rel`, a `/`-separated path relative to it. */
export const prunedModule = (rel) =>
  SKIP_EXT.test(rel) || (MODULE_SKIP.test(rel) && !NOTICE.test(rel));
