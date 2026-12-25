// Thin fetch wrapper over Moodle's Web-Services REST API; a wstoken authenticates every call —
// no cookies. Protocol reference: docs/MOODLE.md.
import { CodedError, fetchUpstream } from '../lib/errors.js';
import { enterMoodle, moodleGate } from './gate.js';
import { challengeRoute, openChallenge, waitChallenge } from './challenge.js';
import { currentSite, underSite } from './site.js';

// A server fault: the wall is a 3xx or a 200, never a 5xx (docs/MOODLE.md § Bot protection).
const serverFault = (res) => res.status >= 500 && res.status < 600;

// An answer shaped like the bot wall: a redirect, or a page where a WS body or a file was due.
function wallShaped(res) {
  if (serverFault(res)) return false;
  return (
    (res.status >= 300 && res.status < 400) ||
    (res.headers.get('content-type') ?? '').includes('text/html')
  );
}

// Captcha solves one call waits for: the first and one more, so a site that walls the solved
// browser cannot spin.
const MAX_WAITS = 2;

// headMs: time to the response head per attempt. stallMs: longest gap in a window body (curl's
// --speed-time 120, downloader/server/src/services/autodl.js). Tests shorten both.
const deps = { headMs: 60_000, stallMs: 120_000 };

/** Tests shorten the head and stall timeouts; → a function restoring the previous one. */
export function configureWsClient(overrides) {
  const prev = { ...deps };
  Object.assign(deps, overrides);
  return () => Object.assign(deps, prev);
}

// Runs one attempt `run(init)` that also aborts with a TimeoutError if no head arrives in headMs;
// the timer ends with the head, so only the caller's signal reaches the body read.
async function withHeadTimeout(init, run) {
  const headCtl = new AbortController();
  const timer = setTimeout(
    () =>
      headCtl.abort(new DOMException(`no response within ${deps.headMs / 1000}s`, 'TimeoutError')),
    deps.headMs,
  );
  const signal = init.signal ? AbortSignal.any([init.signal, headCtl.signal]) : headCtl.signal;
  try {
    return await run({ ...init, signal });
  } finally {
    clearTimeout(timer);
  }
}

// Every Moodle request: `routedFetch`, plus one resend of a 5xx after the gate's cooldown, still
// holding the lock; a 5xx again is `moodle_upstream_error` (docs/MOODLE.md § Bot protection).
async function moodleFetch(url, init, opts = {}) {
  const res = await routedFetch(url, init, opts);
  if (!serverFault(res)) return res;
  const type1 = res.headers.get('content-type') || 'no content-type';
  console.warn(
    `moodle ${opts.label ?? ''}HTTP ${res.status}, ${type1} via ${ROUTE.get(res) ?? 'node'}, ` +
      `resending once in ${moodleGate.cooldownMs} ms: ${String(url).split('?')[0]}`,
  );
  await discard(res);
  await sleepUnlessAborted(moodleGate.cooldownMs, init.signal ?? moodleGate.signal());
  const again = await routedFetch(url, init, opts);
  if (!serverFault(again)) return again;
  await discard(again);
  const type = again.headers.get('content-type') || 'no content-type';
  throw new MoodleUpstreamError(`${opts.label ?? ''}HTTP ${again.status}, ${type}`);
}

// Waits `ms`, ending early with the signal's reason when it aborts.
function sleepUnlessAborted(ms, signal) {
  signal?.throwIfAborted();
  if (!(ms > 0)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

// One send: the gate, then Node's fetch or the challenge window's page; a wall reopens
// the window and resends through it (docs/MOODLE.md § Bot protection; `route`/`reopen` there).
async function routedFetch(
  url,
  init,
  { route = true, reopen = route, label = '', wall = wallShaped, stream = false } = {},
) {
  await enterMoodle(String(url).split('?')[0]);
  // The request's own signal: a caller that hung up stops waiting on a captcha. `wall` says whether
  // an answer is the bot wall; an endpoint whose real reply is text/html passes its own.
  const call = {
    signal: init.signal ?? moodleGate.signal(),
    waits: reopen ? 0 : MAX_WAITS,
    wall,
    stream,
  };
  const window = route ? challengeRoute(url) : null;
  let res = window ? await windowFetch(window, url, init, call) : await nodeFetch(url, init);
  const site = currentSite();
  if (!reopen || !site || !underSite(String(url), site)) return res;
  while (await wall(res)) {
    await res.body?.cancel().catch(() => {});
    const err = new WsBlockedError(`${label}${wallDetail(res)}`, ROUTED);
    const state = await reopenOn(site, call);
    // A wall through the window itself is resent only after a solve; else the 503 says the state.
    const resend = state === 'solved' || (state === 'ready' && ROUTE.get(res) === 'node');
    if (!resend) {
      // A wall the window itself met while still on the site is the site refusing, not a clearance to earn.
      const walled =
        state === 'ready' && ROUTE.get(res) === 'window' && !!challengeRoute(url)?.onSite();
      err.params = { ...err.params, challengeWindow: walled ? 'walled' : state };
      throw err;
    }
    const reopened = challengeRoute(url);
    if (!reopened) throw windowClosed();
    res = await windowFetch(reopened, url, init, call);
  }
  return res;
}

// The window on `site`, waiting out a captcha while `call` has waits left; else it reports it.
async function reopenOn(site, call) {
  if (call.waits >= MAX_WAITS) return unlessEnded(await openChallenge(site));
  const state = unlessEnded(await waitChallenge(site, call.signal));
  if (state === 'solved') call.waits++;
  return state;
}

async function nodeFetch(url, init) {
  const res = await withHeadTimeout(init, (i) => fetchUpstream(url, i));
  ROUTE.set(res, 'node');
  return res;
}

// Closed mid-call or mid-wait: block mode is over, so the user's repeat goes out on Node.
const windowClosed = () => new WsBlockedError('the challenge window was closed');

// The window ended and no browser could launch another: a routed block whose 503 says so.
function noBrowser() {
  const err = new WsBlockedError('no browser window could open', ROUTED);
  err.params = { ...err.params, challengeWindow: false };
  return err;
}

// A wait that ended without the page on the site, as the call's error.
function unlessEnded(state) {
  if (state === 'timeout') throw new SiteCaptchaTimeoutError();
  if (state === 'closed') throw windowClosed();
  return state;
}

// On the captcha, a call with no waits left (getPublicConfig has none) is refused unsent. A page the
// site moved to the captcha mid-call is the same wall: reopened once and resent (every routed call is a read).
async function windowFetch(window, url, init, call) {
  let res;
  for (let resent = false; ; resent = true) {
    if (!window.onSite()) {
      if (call.waits >= MAX_WAITS)
        throw new WsBlockedError('the challenge window is still on the captcha', ROUTED);
      const state = await reopenOn(window.site, call);
      if (state === false) throw noBrowser();
      const now = challengeRoute(url);
      if (!now) throw windowClosed();
      window = now;
    }
    try {
      // The page times the head and any body stall itself; a call with no file body to stream also gets
      // a Node-side backstop for a page that never answers (a file open or preflight stays unbounded there, freed by its caller's signal).
      res = await window.fetch(url, init, {
        lost: () => lostBody(window),
        headMs: deps.headMs,
        stallMs: deps.stallMs,
        backstopMs: call.stream ? 0 : deps.headMs + deps.stallMs,
      });
      break;
    } catch (err) {
      if (err?.backstop) throw err; // a hung page, not a closed window: site_unreachable
      if (window.gone(err)) throw windowClosed();
      if (window.onSite()) throw err;
      if (resent) throw new WsBlockedError('the challenge window left the site', ROUTED);
    }
  }
  ROUTE.set(res, 'window');
  if (!(await call.wall(res))) await window.passed();
  return res;
}

// A body slice the page could not hand over: a closed window is block mode over, one moved off the site is a wall.
const lostBody = (window) =>
  window.gone() || window.onSite()
    ? windowClosed()
    : new WsBlockedError('the challenge window left the site', ROUTED);

// Which transport answered each Response ('node' | 'window'), for the WsError log line.
const ROUTE = new WeakMap();

const wallDetail = (res) =>
  res.status >= 300 && res.status < 400
    ? `HTTP ${res.status} redirect`
    : `HTTP ${res.status}, ${res.headers.get('content-type') || 'no content-type'}`;

// A redirect to the site's own /login/ (Moodle's require_login), whatever its relative or absolute form.
function toSiteLogin(res) {
  const site = currentSite();
  const loc = res.headers.get('location');
  if (!site || !loc) return false;
  try {
    const to = new URL(loc, res.url || site);
    return to.origin === new URL(site).origin && to.pathname.startsWith('/login/');
  } catch {
    return false;
  }
}

// The BIU video list's real reply is JSON served as text/html, so it is a wall only when it is a
// redirect or a 200 whose body is not JSON; any other status is the site saying it has no such page.
// A redirect to the site's own /login/ is Moodle's require_login (no block for this user), not a wall.
async function videoListWall(res) {
  if (res.status >= 300 && res.status < 400) return !toSiteLogin(res);
  if (res.status !== 200) return false;
  try {
    JSON.parse(await res.clone().text());
    return false;
  } catch (e) {
    if (e?.backstop) throw e; // a hung pull, not a non-JSON body
    return true;
  }
}

/** A Moodle WS exception body ({ exception, errorcode, message }) surfaced as an Error. */
export class WsError extends CodedError {
  constructor(errorcode, message) {
    // errorcode in the message too: Sentry gets the message, never `params`, and Moodle's is localized.
    super(
      'moodle_ws_error',
      { errorcode, detail: message ?? null },
      message ? `${message} (${errorcode})` : errorcode,
    );
    this.name = 'WsError';
    this.errorcode = errorcode;
  }
}

// Build the WsError for a Moodle exception body `res` answered, logging its errorcode, debuginfo and
// route. `secrets` are blanked from debuginfo, which can echo a rejected param's value verbatim.
function wsFault(body, res, label, secrets = []) {
  const err = new WsError(body.errorcode, body.message);
  let debug = typeof body.debuginfo === 'string' ? body.debuginfo : '';
  // A short value would blank unrelated text; real tokens are 32 and 64 chars.
  for (const s of secrets)
    if (String(s ?? '').length >= 8) debug = debug.split(String(s)).join('<redacted>');
  console.warn(
    `moodle ${label}: ${body.errorcode} via ${(res && ROUTE.get(res)) ?? 'node'}` +
      (debug ? `, debuginfo: ${debug.slice(0, 500)}` : ''),
  );
  return err;
}

/**
 * The site answered with a bot-protection challenge instead of what was asked for — an HTML
 * page or a redirect where a WS body or a file was due. A site behind a bot manager (BIU's Radware)
 * serves one (HTTP 200, text/html) to a client it reads as automated, so this is a distinct failure
 * from a WS fault and never a JSON parse bug.
 */
export class WsBlockedError extends CodedError {
  // `routed`: thrown by a call the challenge window can carry, so only it turns block mode on.
  constructor(detail, { routed = false } = {}) {
    super(
      'site_blocked',
      { detail },
      `the site is refusing automated requests — it served a bot-protection challenge ` +
        `instead of a valid response (${detail}); wait a few minutes and retry`,
    );
    this.name = 'WsBlockedError';
    this.routed = routed;
  }
}

const ROUTED = { routed: true };

/** Moodle answered a 5xx twice, one cooldown apart: a server fault, not the wall and not the token. */
export class MoodleUpstreamError extends CodedError {
  constructor(detail) {
    super(
      'moodle_upstream_error',
      { detail },
      `the Moodle site answered with a server error (${detail}); try again in a moment`,
    );
    this.name = 'MoodleUpstreamError';
  }
}

/** A captcha a routed call waited on, unsolved within captchaMs: not a block, so never `blocked()`. */
export class SiteCaptchaTimeoutError extends CodedError {
  constructor() {
    super(
      'site_captcha_timeout',
      {},
      "the captcha in the site's challenge window was not solved in time",
    );
    this.name = 'SiteCaptchaTimeoutError';
  }
}

/** @returns {boolean} true when a thrown error is the site's bot-protection challenge. */
export function blocked(err) {
  return err instanceof WsBlockedError;
}

// Moodle answers a dead/expired token with HTTP 200 + an exception body, not a 401.
// The signal is the errorcode, so key on it rather than the message text.
const INVALID_TOKEN_CODES = new Set(['invalidtoken', 'accessexception']);

/** @returns {boolean} true when a thrown WsError is Moodle's invalid/expired-token signal. */
export function invalidToken(err) {
  return err instanceof WsError && INVALID_TOKEN_CODES.has(err.errorcode);
}

// Drop a body nobody will read: a window's page keeps it until read or cancelled (challenge.js).
const discard = (res) => res.body?.cancel().catch(() => {});

// The token is minted as the mobile app's, and Moodle's is_moodle_app() gates app-only functions
// on `MoodleMobile` in the UA.
const APP_USER_AGENT = 'MoodleMobile 4.4.0 (44000)';

// A challenge answers 302 or 200 text/html; parsing either as JSON would only report a
// SyntaxError, hiding the real cause. Check before touching the body.
async function jsonOrBlocked(res) {
  const type = res.headers.get('content-type') ?? '';
  const redirect = res.status >= 300 && res.status < 400;
  if (!redirect && type.includes('json')) return res.json();
  await discard(res);
  if (redirect) throw new WsBlockedError(`HTTP ${res.status} redirect`, ROUTED);
  throw new WsBlockedError(`HTTP ${res.status}, ${type || 'no content-type'}`, ROUTED);
}

// One WS call against `site`. With `post`, the extra params move to a form-encoded body. An `.exception` body (under HTTP 200) throws WsError; a non-JSON answer is the
// challenge → WsBlockedError.
async function callWs(site, token, fn, params = {}, { post = false } = {}) {
  const url = new URL(`${site}/webservice/rest/server.php`);
  url.searchParams.set('wstoken', token);
  url.searchParams.set('moodlewsrestformat', 'json');
  url.searchParams.set('wsfunction', fn);

  const init = { headers: { 'User-Agent': APP_USER_AGENT } };
  if (post) {
    const form = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) form.set(k, String(v));
    init.method = 'POST';
    init.body = form;
    init.headers['Content-Type'] = 'application/x-www-form-urlencoded';
  } else {
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  }

  const res = await moodleFetch(url, init);
  const body = await jsonOrBlocked(res);
  if (body && body.exception) throw wsFault(body, res, fn, [token]);
  return body;
}

/** The root answered, but not as Moodle: the path does not exist there, or its JSON is not Moodle's. */
export class NotMoodleError extends Error {
  constructor(detail) {
    super(`not a Moodle answer (${detail})`);
    this.name = 'NotMoodleError';
  }
}

/** A 3xx where a WS body was due; `location` is the absolute http(s) target, or null when there is none. */
export class WsRedirectError extends WsBlockedError {
  constructor(status, location) {
    super(`HTTP ${status} redirect`, ROUTED);
    this.name = 'WsRedirectError';
    this.location = location;
  }
}

// `location` resolved against the request URL, or null when absent, unparseable or not http(s).
function redirectTarget(location, requestUrl) {
  if (!location) return null;
  try {
    const u = new URL(location, requestUrl);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null;
  } catch {
    return null;
  }
}

// A server with no such script answers these; a bot wall answers 200 or a redirect, or 403 (Cloudflare).
const NO_SUCH_PATH = new Set([404, 405, 410]);

/**
 * tool_mobile_get_public_config on a candidate root, through the no-login AJAX endpoint the mobile
 * app itself asks first → its data ({ wwwroot, enablemobilewebservice, maintenanceenabled, … }).
 * Throws NotMoodleError, WsError (a Moodle exception envelope), WsRedirectError or WsBlockedError.
 */
export async function getPublicConfig(root, { timeoutMs = 10_000 } = {}) {
  const methodname = 'tool_mobile_get_public_config';
  const url = `${root}/lib/ajax/service-nologin.php?info=${methodname}`;
  // Manual, so the caller sees the redirect: a POST fetch follows would arrive as a GET.
  const res = await moodleFetch(
    url,
    {
      method: 'POST',
      redirect: 'manual',
      headers: { 'User-Agent': APP_USER_AGENT, 'Content-Type': 'application/json' },
      body: JSON.stringify([{ index: 0, methodname, args: {} }]),
      signal: AbortSignal.timeout(timeoutMs),
    },
    { reopen: false },
  );
  if (res.status >= 300 && res.status < 400) {
    await discard(res);
    throw new WsRedirectError(res.status, redirectTarget(res.headers.get('location'), url));
  }
  const type = res.headers.get('content-type') ?? '';
  if (NO_SUCH_PATH.has(res.status) && !type.includes('json')) {
    await discard(res);
    throw new NotMoodleError(`HTTP ${res.status}`);
  }
  const body = await jsonOrBlocked(res).catch((e) => {
    if (e instanceof SyntaxError) throw new NotMoodleError('unparseable JSON');
    throw e;
  });
  // Per call: [{ error:false, data }] or [{ error:true, exception }]; a failure before any call
  // (bad request, site-level refusal) is one bare { error, errorcode } object.
  const [first] = Array.isArray(body) ? body : [];
  if (first?.error === false && first.data && typeof first.data === 'object') return first.data;
  const exception = first?.error === true ? first.exception : body;
  if (exception && typeof exception === 'object' && typeof exception.errorcode === 'string') {
    throw wsFault(exception, res, methodname);
  }
  throw new NotMoodleError('JSON, not a Moodle envelope');
}

/** core_webservice_get_site_info → parsed JSON (identity, functions, downloadfiles, release). */
export function getSiteInfo(site, token) {
  return callWs(site, token, 'core_webservice_get_site_info');
}

/** core_course_get_contents(courseId) → the sections array. Throws WsError on a WS exception. */
export function getCourseContents(site, token, courseId) {
  return callWs(site, token, 'core_course_get_contents', { courseid: courseId });
}

/** mod_assign_get_assignments(courseids[0]) → { courses: [{ id, assignments[] }], warnings }. */
export function getAssignments(site, token, courseId) {
  return callWs(site, token, 'mod_assign_get_assignments', { 'courseids[0]': courseId });
}

/**
 * core_enrol_get_users_courses(userid) → the user's enrolled courses (id, shortname, fullname, visible, enddate, …).
 * With `lang`, Moodle's multilang filter reduces each name to that language; sites without it ignore the flags.
 */
export function getUserCourses(site, token, userid, lang) {
  const filter = lang ? { moodlewssettingfilter: 'true', moodlewssettinglang: lang } : {};
  return callWs(site, token, 'core_enrol_get_users_courses', { userid, ...filter });
}

/** core_course_get_course_module(cmid) → { cm, warnings }; `cm.course` is the module's course id. */
export function getCourseModule(site, token, cmid) {
  return callWs(site, token, 'core_course_get_course_module', { cmid });
}

// What the Moodle app adds to every site-plugin call (moodleapp siteplugins.ts addDefaultArgs).
const APP_ARGS = {
  appid: 'com.moodle.moodlemobile',
  appversioncode: 45000,
  appversionname: '4.5.0',
  applang: 'he',
  appcustomurlscheme: 'moodlemobile',
  appisdesktop: 0,
  appismobile: 1,
  appiswide: 0,
  appplatform: 'android',
};

/**
 * mod_videostream's Moodle-app handler through tool_mobile_get_content → { templates: [{ id, html }], … },
 * the page the app renders, its `<video>` naming the .mp4. Sent exactly as the app does: a POST with
 * the `moodlewssetting*` flags, `userid` among the args and never `id` — less crashes the handler.
 * See docs/MOODLE.md § Videostream.
 */
export function getVideostreamContent(site, token, { courseid, cmid, userid }) {
  const args = { courseid, cmid, userid, ...APP_ARGS };
  const params = {
    moodlewssettingfilter: 'true',
    moodlewssettingfileurl: 'true',
    moodlewssettinglang: 'he',
    component: 'mod_videostream',
    method: 'view_videostream',
  };
  Object.entries(args).forEach(([name, value], i) => {
    params[`args[${i}][name]`] = name;
    params[`args[${i}][value]`] = value;
  });
  return callWs(site, token, 'tool_mobile_get_content', params, { post: true });
}

/**
 * BIU's sidebar video block list for a course: the `videos` and `zoomvideos` entries, or [] when the
 * site has no such block (a 404, a non-JSON reply that is not a wall). No token, no cookie sent.
 * A wall is blocked as any WS call's (docs/MOODLE.md § The BIU video block).
 * @returns {Promise<object[]>}
 */
export async function getVideoBlockEntries(site, courseId) {
  const url = new URL(`${site}/blocks/video/ajax/get_video_data_biu.php`);
  url.searchParams.set('course', `course-${courseId}`);
  // A Moodle 5xx (after moodleFetch's one resend) is "no block rows", not a failed /list.
  const res = await moodleFetch(
    url,
    { headers: { 'User-Agent': APP_USER_AGENT } },
    { wall: videoListWall, label: 'video block: ' },
  ).catch((err) => {
    if (err instanceof MoodleUpstreamError) return null;
    throw err;
  });
  if (!res) return [];
  if (res.status !== 200) {
    await discard(res);
    return [];
  }
  const body = JSON.parse(await res.text());
  return [body?.zoomvideos, body?.videos].flatMap((list) => (Array.isArray(list) ? list : []));
}

// Pluginfile authenticates by a query-string token. Set via the URL API: fileurl may already
// carry ?forcedownload=1, and concatenating ?token= would break it.
export function pluginfileUrl(fileurl, token) {
  const u = new URL(fileurl);
  u.searchParams.set('token', token);
  return u.toString();
}

// Why a pluginfile answer is not the file, or null when it is: a dead token and a bot challenge
// both answer HTTP 200, and either would be saved as the file. See docs/MOODLE.md.
async function pluginfileFault(res, url) {
  if (res.status >= 300 && res.status < 400)
    return new WsBlockedError(`pluginfile: HTTP ${res.status} redirect`, ROUTED);
  const type = res.headers.get('content-type') ?? '';
  if (type.includes('text/html'))
    return new WsBlockedError(`pluginfile: HTTP ${res.status}, ${type}`, ROUTED);
  if (!type.includes('application/json')) return null;
  const body = await res.json().catch(() => null);
  const clean = new URL(url);
  const token = clean.searchParams.get('token');
  if (body?.errorcode) return wsFault(body, res, 'pluginfile', [token]);
  // Without the token: the message and params reach the page, the log and Sentry.
  clean.searchParams.delete('token');
  return new CodedError(
    'moodle_file_unreadable',
    { url: clean.href },
    `pluginfile served JSON, not a file: ${clean.href}`,
  );
}

// The file's full size from a ranged answer's Content-Range, else a whole answer's Content-Length.
function totalSize(res) {
  const range = /\/(\d+)\s*$/.exec(res.headers.get('content-range') ?? '');
  if (range) return Number(range[1]);
  const len = res.status === 200 ? res.headers.get('content-length') : null;
  return len ? Number(len) : null;
}

// Preflight a tokened pluginfile URL — the last point to report a dead token or a challenge before
// server/ fetches it. → the file's size in bytes, or null when the answer did not say.
export async function assertPluginfileReadable(url, signal) {
  const res = await moodleFetch(
    url,
    { headers: { Range: 'bytes=0-0', 'User-Agent': APP_USER_AGENT }, signal },
    { label: 'pluginfile: ', stream: true },
  );
  const fault = await pluginfileFault(res, url);
  await res.body?.cancel().catch(() => {});
  if (fault) throw fault;
  return totalSize(res);
}

// Open a tokened pluginfile URL for streaming, `range` passed through → the Response, its body
// unread. Throws as assertPluginfileReadable does when the answer is not the file.
export async function openPluginfile(url, { range, signal } = {}) {
  const headers = { 'User-Agent': APP_USER_AGENT };
  if (range) headers.Range = range;
  const res = await moodleFetch(url, { headers, signal }, { label: 'pluginfile: ', stream: true });
  const fault = await pluginfileFault(res, url);
  if (fault) {
    await res.body?.cancel().catch(() => {});
    throw fault;
  }
  return res;
}

// Captured headers never replayed to the host: a range or validator would cut the body at the wrong
// offset, and the rest are per-connection.
const UNREPLAYED = new Set([
  'range',
  'if-range',
  'if-none-match',
  'if-modified-since',
  'host',
  'content-length',
]);

// Open a non-pluginfile file on the Moodle host for streaming — a media link —
// with its captured `[{name, value}]` headers (cookies included) and `range` → the Response, body
// unread. An HTML answer where a file was due is the bot challenge.
export async function openMoodleFile(url, { headers = [], range, signal } = {}) {
  const sent = {};
  for (const { name, value } of headers) {
    if (!name.startsWith(':') && !UNREPLAYED.has(name.toLowerCase())) sent[name] = value;
  }
  if (range) sent.Range = range;
  const res = await moodleFetch(url, { headers: sent, signal }, { route: false });
  const type = res.headers.get('content-type') ?? '';
  if (res.ok && type.includes('text/html')) {
    await res.body?.cancel().catch(() => {});
    throw new WsBlockedError(`HTTP ${res.status}, ${type}`);
  }
  return res;
}

// Parse the numeric course id from a Moodle course URL (…/course/view.php?id=109063).
// Returned as a string to match the WS &courseid= usage.
export function courseIdFrom(courseUrl) {
  const id = new URL(courseUrl).searchParams.get('id');
  if (!id || !/^\d+$/.test(id))
    throw new CodedError(
      'course_url_no_id',
      { url: courseUrl },
      `no numeric course id in URL: ${courseUrl}`,
    );
  return id;
}
