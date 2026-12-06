const { spawn } = require('node:child_process');
const { isAbsolute, join } = require('node:path');

/** The database `{path}` route for a target (merged, merged summary, assignment-generated, assignment, lecture, overview);
 *  `null` for a refused shape, listed in `docs/RENDERER.md`. */
function dataFileRoute({ course, lecture, assignment, name, generated, kind, merged, summary }) {
  const q = encodeURIComponent;
  if (summary !== undefined && (summary !== true || merged === undefined)) return null;
  if (merged !== undefined) {
    if (!merged || [name, lecture, assignment, generated].some((value) => value !== undefined)) {
      return null;
    }
    return `/courses/${q(course)}/merged/${q(merged)}/${summary ? 'summary/' : ''}pdf/path`;
  }
  if (generated !== undefined) {
    if (name !== undefined || !assignment) return null;
    return `/courses/${q(course)}/assignments/${q(assignment)}/generated/${q(generated)}/path`;
  }
  if (assignment) return `/courses/${q(course)}/assignments/${q(assignment)}/files/${q(name)}/path`;
  if (lecture) {
    return `/courses/${q(course)}/lectures/${q(lecture)}/files/${q(name)}/path?kind=${q(kind ?? 'lecture')}`;
  }
  return `/courses/${q(course)}/overview/files/${q(name)}/path`;
}

/** Resolve a target to its path through `database/` — `{path}` or `{error, code?}`, a 404 being the one
 *  coded failure (`file_not_found`). Identifiers in: the renderer never hands main a path (docs/RENDERER.md). */
async function dataFilePath(target, { url, secret }) {
  if (!url) return { error: 'the database service is not running' };
  const route = dataFileRoute(target ?? {});
  if (route === null) return { error: 'invalid target' };
  try {
    const response = await fetch(`${url}${route}`, {
      headers: { 'X-FastStudy-Secret': secret },
    });
    if (response.status === 404) {
      return { error: 'database answered 404', code: 'file_not_found' };
    }
    if (!response.ok) return { error: `database answered ${response.status}` };
    const { path } = await response.json();
    return { path };
  } catch (error) {
    return { error: error.message };
  }
}

/** Windows' "Open with" chooser on one data file: `undefined` or `{error}`. Off Windows, `unsupported`
 *  without asking the database. Settles on the child's `spawn` or `error` event, never on the call. */
async function openDataFileWith(target, database, platform = process.platform) {
  if (platform !== 'win32') return { error: 'unsupported' };
  const { path, ...failure } = await dataFilePath(target, database);
  if (failure.error !== undefined) return failure;
  return new Promise((resolve) => {
    // OpenWith.exe, not rundll32's OpenAs_RunDLL, which starts but shows no window on current Windows 11.
    // An argv array, never a shell: the path is passed verbatim.
    const openWith = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'OpenWith.exe');
    const child = spawn(openWith, [path], {
      detached: true,
      stdio: 'ignore',
    });
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
    child.once('error', (failure) => resolve({ error: failure.message }));
  });
}

/** Select one data file in the OS file manager: `undefined` or `{error}`. `show` is injected so the
 *  tests run without Electron; `showItemInFolder` reports nothing, so a resolved path is success. */
async function revealDataFile(target, database, show) {
  const { path, ...failure } = await dataFilePath(target, database);
  if (failure.error !== undefined) return failure;
  show(path);
}

/** Select an absolute path in the file manager: `undefined` or `{error}`. `show` is `showItemInFolder`,
 *  which only selects and never launches, so a renderer-supplied path starts nothing; a UNC/network path (`//`, `\\`) is refused so Explorer never
 *  contacts a remote host (docs/RENDERER.md). */
function revealPath(target, show) {
  if (typeof target !== 'string' || !isAbsolute(target) || /^[\\/]{2}/.test(target))
    return { error: 'invalid target' };
  show(target);
}

module.exports = { dataFilePath, dataFileRoute, openDataFileWith, revealDataFile, revealPath };
