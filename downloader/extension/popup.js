/* global discoverServer */
// Set on open by bridge.js's discoverServer(): {base, secret}, or {running: false} when the app is closed.
let server = null;

// Every call to our server carries the launch secret when the bridge gave one.
function api(path, init = {}) {
  const headers = { ...init.headers };
  if (server.secret) headers['X-FastStudy-Secret'] = server.secret;
  return fetch(`${server.base}${path}`, { ...init, headers });
}

// The server accepts at most 30 playlists and 100 other captures per classification.
const MAX_HLS_CAPTURES = 30;
const MAX_OTHER_CAPTURES = 100;
const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be']);

const msg = (key, ...subs) => chrome.i18n.getMessage(key, subs.map(String));

// Direction and language follow Chrome's UI language, as the _locales folder Chrome picked does.
document.documentElement.dir = msg('@@bidi_dir');
document.documentElement.lang = msg('@@ui_locale').replace('_', '-');

let courses = [];
let capture = null;
// A captured audio file, offered only on a page with no captured video or playlist.
let audioUrl = null;
// True when `capture` is the captured audio: the video send path carries it with `media:'audio'`.
let captureIsAudio = false;
let youtubeUrl = null;
let pdfUrl = null;
let tabTitle = '';
// The right-click-received file pending in storage.session, shown in place of the tab's own source.
const RECEIVED_KEY = 'received';
let received = false;
// 'app' saves into a course in FastStudy; 'general' into the computer folder the server keeps.
let mode = 'app';
let generalFolder = '';
// The live course-structure mode, for a typed-in course not in `courses` yet; null when unknown.
let courseStructure = null;
// Whether the course in the field takes only lectures: its kind choice is hidden and new items are lectures.
let lecturesOnly = false;

function $(id) {
  return document.getElementById(id);
}

function translateStatic() {
  for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = msg(el.dataset.i18n);
  for (const el of document.querySelectorAll('[data-i18n-placeholder]')) {
    el.placeholder = msg(el.dataset.i18nPlaceholder);
  }
  for (const el of document.querySelectorAll('[data-i18n-aria-label]')) {
    el.setAttribute('aria-label', msg(el.dataset.i18nAriaLabel));
  }
}

// Shows the fields of one mode; each mode-specific field carries `data-mode`.
function applyMode(next) {
  mode = next;
  for (const el of document.querySelectorAll('[data-mode]')) el.hidden = el.dataset.mode !== mode;
  $('kinds').hidden ||= lecturesOnly;
  // A received file keeps its original name in both modes.
  if (received) $('fileNameField').hidden = true;
  document.querySelector(`input[name="mode"][value="${mode}"]`).checked = true;
}

// The tab title as a Windows-legal file stem, the server adding the extension. The server enforces
// the same rule (validate.js::storedName); this only keeps the prefill from changing under the user.
function suggestFileName(title) {
  const stem = title
    .replace(/ - YouTube$/, '')
    .replace(/\.pdf$/i, '')
    // eslint-disable-next-line no-control-regex -- control characters are illegal in a Windows name
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .trim();
  return [...stem]
    .slice(0, 80)
    .join('')
    .replace(/[. ]+$/, '');
}

// A lectures-only course sends `lecture`, except for a name that is already one of its recitations,
// which keeps its real kind so a PDF attaches to it instead of creating a lecture beside it.
function getKind() {
  if (lecturesOnly) {
    const course = findCourse($('course').value);
    const name = $('lecture').value.trim();
    const isRecitation = course?.recitations?.includes(name) && !course.lectures.includes(name);
    return isRecitation ? 'recitation' : 'lecture';
  }
  return document.querySelector('input[name="kind"]:checked').value;
}

function findCourse(name) {
  return courses.find((c) => c.name === name);
}

// A listed course carries its own flag; a typed-in one follows the live mode, visible when unknown.
function isLecturesOnly(courseName) {
  const course = findCourse(courseName);
  return course ? !!course.lectures_only : courseStructure === 'lectures_all';
}

function setStatus(text, danger = false) {
  const el = $('status');
  el.textContent = text;
  el.classList.toggle('status--danger', danger);
}

// The one line under the button: a translated headline, plus the server's own prose verbatim.
function showResult(headline, { detail = '', ok = false, neutral = false } = {}) {
  $('resultHeadline').textContent = headline;
  $('resultDetail').textContent = detail;
  $('resultDetail').hidden = !detail;
  $('result').className = neutral ? 'result' : `result ${ok ? 'result--ok' : 'result--danger'}`;
  $('result').hidden = false;
}

function clearResult() {
  $('result').hidden = true;
}

// A user-typed name kept as one directional run inside a translated sentence.
const isolate = (text) => `⁨${text}⁩`;

// ── Name suggestions: a port of frontend/src/shared/utils/nextName.ts ──

const KW = 'lecture|lec|lesson|session|class|recitation|tutorial|הרצאה|שיעור|תרגול|תרגיל|מפגש';
// The first keyword followed by a number wins; else a short number ending the name.
const KEY = new RegExp(
  `^(.*?(?<![\\p{L}\\p{N}])(?:${KW}))\\s*#?\\s*(\\d+)(?:\\.(\\d+))?(?!\\d)`,
  'iu',
);
const END = /^(.*?)(?<![\d.])(\d{1,3})(?:\.(\d+))?\s*$/u;

// A recitation has no sub-sessions, so a name with a sub is no recitation's.
function parseName(name, kind) {
  const m = name.match(KEY) ?? name.match(END);
  if (!m) return null;
  if (kind === 'recitation' && m[3]) return null;
  const prefix = m[1].trim();
  if (!prefix) return null;
  return {
    name,
    kind,
    prefix,
    n: parseInt(m[2], 10),
    sub: m[3] ? parseInt(m[3], 10) : 0,
  };
}

// The newest parsed name: highest number, then a recitation after a lecture on the same number (the
// merged order of a lectures-only course), then highest sub. Null when none parse.
function newest(parsed) {
  const items = parsed.filter(Boolean);
  if (!items.length) return null;
  const rank = (p) => (p.kind === 'recitation' ? 1 : 0);
  const later = (a, b) => a.n - b.n || rank(a) - rank(b) || a.sub - b.sub;
  return items.reduce((a, b) => (later(a, b) > 0 ? a : b));
}

function latestName(names, kind) {
  return newest(names.map((name) => parseName(name, kind)));
}

// A lectures-only course's newest item over its lectures and recitations together.
function latestMerged(course) {
  return newest([
    ...course.lectures.map((name) => parseName(name, 'lecture')),
    ...(course.recitations ?? []).map((name) => parseName(name, 'recitation')),
  ]);
}

function fallbackPrefix(kind) {
  return msg(kind === 'recitation' ? 'dirRecitation' : 'dirLecture');
}

// The number comes from both lists, the prefix from the lectures, since the new item is a lecture.
function nextMergedName(course) {
  const latest = latestMerged(course);
  const prefix = latestName(course.lectures, 'lecture')?.prefix ?? fallbackPrefix('lecture');
  if (!latest) return `${prefix} 1`;
  if (latest.kind === 'lecture' && latest.sub === 1) return `${prefix} ${latest.n}.2`;
  return `${prefix} ${latest.n + 1}`;
}

function nextLectureName(course) {
  if (!course) return '';
  if (course.lectures_only) return nextMergedName(course);
  const latest = latestName(course.lectures, 'lecture');
  if (!latest) return `${fallbackPrefix('lecture')} 1`;
  if (latest.sub === 1) return `${latest.prefix} ${latest.n}.2`;
  return `${latest.prefix} ${latest.n + 1}`;
}

function nextRecitationName(course) {
  const latest = course ? latestName(course.recitations ?? [], 'recitation') : null;
  return latest ? `${latest.prefix} ${latest.n + 1}` : `${fallbackPrefix('recitation')} 1`;
}

// mode 'next' names a fresh session (a video); 'latest' the newest existing one (a PDF attaches to
// the lecture just watched), empty when there is none.
function suggestName(courseName, kind, mode) {
  const course = findCourse(courseName);
  if (mode === 'latest') {
    if (course?.lectures_only) return latestMerged(course)?.name ?? '';
    const items = kind === 'recitation' ? (course?.recitations ?? []) : (course?.lectures ?? []);
    return latestName(items, kind)?.name ?? '';
  }
  return kind === 'recitation' ? nextRecitationName(course) : nextLectureName(course);
}

function fillDatalist(list, names) {
  list.replaceChildren(
    ...names.map((name) => {
      const opt = document.createElement('option');
      opt.value = name;
      return opt;
    }),
  );
}

function refreshLectureSuggestions() {
  const courseName = $('course').value;
  const course = findCourse(courseName);
  lecturesOnly = isLecturesOnly(courseName);
  $('kinds').hidden = mode !== 'app' || lecturesOnly;
  // In a lectures-only course the name picks the kind, so suggestions go by the lecture side.
  const kind = lecturesOnly ? 'lecture' : getKind();
  const names = lecturesOnly
    ? [...(course?.lectures ?? []), ...(course?.recitations ?? [])]
    : kind === 'recitation'
      ? (course?.recitations ?? [])
      : (course?.lectures ?? []);
  fillDatalist($('lectures-list'), names);
  $('lecture').placeholder = msg(
    kind === 'recitation' ? 'placeholderRecitation' : 'placeholderLecture',
  );
  const isPdfMode = received || (!youtubeUrl && !capture && !audioUrl && !!pdfUrl);
  $('lecture').value = suggestName(courseName, kind, isPdfMode ? 'latest' : 'next');
}

// False when the server is unreachable, which the status line then says.
// The live mode decides the kind choice for a course the request will create; a failure leaves the
// choice visible.
async function loadCourseStructure() {
  try {
    const res = await api('/course-structure');
    if (res.ok) courseStructure = (await res.json()).course_structure;
  } catch {}
}

async function loadCourses() {
  try {
    const res = await api('/courses');
    if (!res.ok) throw new Error();
    courses = await res.json();
    fillDatalist(
      $('courses-list'),
      courses.map((c) => c.name),
    );
    return true;
  } catch {
    return false;
  }
}

function isYouTubeUrl(url) {
  try {
    return YOUTUBE_HOSTS.has(new URL(url).hostname);
  } catch {
    return false;
  }
}

// PDFs aren't gated like .mp4 streams — Chrome renders them at the tab URL, so the URL comes straight
// off the active tab instead of from sniffed requests.
function isPdfUrl(url) {
  try {
    return new URL(url).pathname.toLowerCase().endsWith('.pdf');
  } catch {
    return false;
  }
}

function shortenUrl(url) {
  try {
    const u = new URL(url);
    return `${u.hostname} … ${u.pathname.split('/').pop()}`;
  } catch {
    return url.slice(0, 80);
  }
}

function formatSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '?';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return msg('sizeGb', (mb / 1024).toFixed(2));
  return msg('sizeMb', mb.toFixed(1));
}

// Select-only ARIA listbox over `options` ({label}); focus stays on the trigger. `relabel(i)` re-renders
// row i after its label changed, the trigger's text included when it is the selected row.
function createListbox(trigger, panel, options, onCommit) {
  const TYPE_AHEAD_MS = 500;
  const valueEl = trigger.querySelector('.select-value');
  let selected = 0;
  let active = -1;
  let typed = '';
  let typedTimer = 0;
  const isOpen = () => !panel.hidden;

  const rows = options.map((o, i) => {
    const row = document.createElement('div');
    row.id = `videoOption${i}`;
    row.setAttribute('role', 'option');
    row.className = 'select-option';
    const text = document.createElement('span');
    row.append(text);
    row.insertAdjacentHTML(
      'beforeend',
      '<svg class="select-check" aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M2.5 6.2l2.4 2.4L9.5 4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>',
    );
    row.addEventListener('mousemove', () => i !== active && setActive(i));
    row.addEventListener('click', () => commit(i));
    return row;
  });
  panel.replaceChildren(...rows);

  function render(i) {
    rows[i].firstChild.textContent = options[i].label;
    if (i === selected) valueEl.textContent = options[i].label;
  }

  function mark() {
    rows.forEach((r, i) => r.setAttribute('aria-selected', String(i === selected)));
    valueEl.textContent = options[selected].label;
  }

  function setActive(i, scroll) {
    rows[active]?.classList.remove('select-option--active');
    active = i;
    rows[i].classList.add('select-option--active');
    trigger.setAttribute('aria-activedescendant', rows[i].id);
    if (scroll) rows[i].scrollIntoView({ block: 'nearest' });
  }

  function open() {
    panel.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    active = -1;
    setActive(selected, true);
  }

  function close() {
    panel.hidden = true;
    trigger.setAttribute('aria-expanded', 'false');
    trigger.removeAttribute('aria-activedescendant');
    typed = '';
  }

  function commit(i) {
    close();
    if (i === selected) return;
    selected = i;
    mark();
    onCommit(i);
  }

  trigger.addEventListener('click', () => (isOpen() ? close() : open()));
  trigger.addEventListener('keydown', (e) => {
    if (!isOpen()) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) {
        e.preventDefault();
        open();
      }
      return;
    }
    const last = options.length - 1;
    let to = null;
    if (e.key === 'ArrowDown') to = active >= last ? 0 : active + 1;
    else if (e.key === 'ArrowUp') to = active <= 0 ? last : active - 1;
    else if (e.key === 'Home') to = 0;
    else if (e.key === 'End') to = last;
    if (to !== null) {
      e.preventDefault();
      setActive(to, true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'Enter' || (e.key === ' ' && !typed)) {
      e.preventDefault();
      commit(active);
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      typed += e.key.toLowerCase();
      clearTimeout(typedTimer);
      typedTimer = setTimeout(() => (typed = ''), TYPE_AHEAD_MS);
      // Same rule as the app's typeAheadIndex: a repeated letter collapses to one and cycles from the next row; a longer prefix searches from the active row so it stays on a match. The label's leading `[…] ` is skipped.
      const prefix = /^(.)\1+$/.test(typed) ? typed[0] : typed;
      const n = options.length;
      const from = prefix.length === 1 ? active + 1 : Math.max(active, 0);
      for (let k = 0; k < n; k++) {
        const idx = (from + k) % n;
        if (
          options[idx].label
            .replace(/^\[[^\]]*\]\s*/, '')
            .toLowerCase()
            .startsWith(prefix)
        ) {
          setActive(idx, true);
          break;
        }
      }
    }
  });
  // Tab away closes without committing.
  trigger.addEventListener('blur', close);
  // Keeps focus on the trigger while a row is clicked, so the blur above does not fire first.
  panel.addEventListener('mousedown', (e) => e.preventDefault());
  document.addEventListener('pointerdown', (e) => {
    if (isOpen() && !trigger.contains(e.target) && !panel.contains(e.target)) close();
  });

  options.forEach((_, i) => render(i));
  mark();
  return { relabel: render };
}

// Cookie is a forbidden fetch() header, so an auth-gated CDN answers the popup no size; the server's
// Node http can replay it.
async function probeSize(url, headers) {
  try {
    const res = await api('/probe-size', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, headers: headers ?? [] }),
    });
    const { bytes } = await res.json();
    return bytes ?? null;
  } catch {
    return null;
  }
}

// Same rule as background.js.
const HLS_SUFFIXES = ['.m3u8', '.panobf2'];

function isHlsUrl(url) {
  try {
    const path = new URL(url).pathname.toLowerCase();
    return HLS_SUFFIXES.some((s) => path.endsWith(s));
  } catch {
    return false;
  }
}

// The server fetches each captured playlist with its headers and answers the streams worth offering,
// best first, the captures it could not read, and which sent .mp4s are HLS segments (absent on an old server).
async function classifyStreams(captures) {
  const res = await api('/hls-streams', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ captures: captures.map(({ url, headers }) => ({ url, headers })) }),
  });
  if (!res.ok) throw new Error(await serverError(res));
  const body = await res.json();
  return { ...body, segments: body.segments ?? [] };
}

function formatDuration(seconds) {
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(h ? 2 : 1, '0');
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

// Two masters can share a file name, so the last two path segments tell them apart.
function streamLabel(stream) {
  const parts = [formatSize(stream.estimatedBytes)];
  if (stream.durationSeconds != null) parts.push(formatDuration(stream.durationSeconds));
  if (stream.hasAudio === false) parts.push(msg('labelNoAudio'));
  let name = stream.url.slice(0, 80);
  try {
    name = new URL(stream.url).pathname.split('/').filter(Boolean).slice(-2).join('/');
  } catch {}
  return `[${parts.join(' · ')}] ${name}`;
}

// A failure the status line carries: the translated headline, the server's prose beneath.
function statusError({ headline, detail }) {
  $('statusDetail').textContent = detail ?? '';
  $('statusDetail').hidden = !detail;
  return headline;
}

// Reads the active tab and this page's captures; shows exactly one source. A video wins over a PDF —
// a captured .mp4 is the rarer, harder thing to get.
async function loadSource() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const pageUrl = tab?.url ?? null;
  tabTitle = tab?.title ?? '';
  if (tab?.id != null) chrome.action.setBadgeText({ tabId: tab.id, text: '' }).catch(() => {});
  if (!pageUrl) return msg('statusNothing');

  if (isYouTubeUrl(pageUrl)) {
    youtubeUrl = pageUrl;
    $('youtubeUrl').value = pageUrl;
    $('youtubeField').hidden = false;
    return msg('statusYoutube');
  }

  const { videoRequests = [] } = await chrome.storage.local.get('videoRequests');
  // Exact-URL match, so captures from another page or tab never leak in.
  const onPage = videoRequests.filter((r) => r.pageUrl === pageUrl);
  let mp4s = onPage.filter((r) => !isHlsUrl(r.url));
  const playlists = onPage.filter((r) => isHlsUrl(r.url)).slice(0, MAX_HLS_CAPTURES);
  let hls = { streams: [], failed: [], segments: [] };
  let hlsError = null;
  if (playlists.length) {
    try {
      // Captures are newest first; an fMP4 stream's segment requests ride along so the server can name them.
      hls = await classifyStreams([...playlists, ...mp4s.slice(0, MAX_OTHER_CAPTURES)]);
      const segments = new Set(hls.segments);
      mp4s = mp4s.filter((r) => !segments.has(r.url));
    } catch (e) {
      hlsError = { headline: msg('errHlsStreams'), detail: e.message };
    }
  }

  // Each option is {capture, label}; an .mp4's label gains its size when the probe answers.
  const options = [
    ...hls.streams.map((s) => ({
      capture: playlists.find((r) => r.url === s.url),
      label: streamLabel(s),
    })),
    ...mp4s.map((capture) => ({ capture, label: `[…] ${shortenUrl(capture.url)}`, probe: true })),
  ].filter((o) => o.capture);

  if (options.length) {
    const picker = createListbox($('videoSelect'), $('videoListbox'), options, (i) => {
      capture = options[i].capture;
      hideOverwrite();
    });
    capture = options[0].capture;
    $('videoField').hidden = false;
    options.forEach(async (o, i) => {
      if (!o.probe) return;
      const bytes = await probeSize(o.capture.url, o.capture.headers);
      o.label = `[${formatSize(bytes)}] ${shortenUrl(o.capture.url)}`;
      picker.relabel(i);
    });
    return options.length === 1 ? msg('statusOneVideo') : msg('statusManyVideos', options.length);
  }

  if (hlsError) return statusError(hlsError);
  // Only a 401/403 on every playlist means the page's cookies are gone; any other failure is shown as-is.
  if (hls.failed.length) {
    const refused = hls.failed.every((f) => /^HTTP 40[13]$/.test(f.detail));
    const headline = msg(refused ? 'errHlsExpired' : 'errHlsStreams');
    return statusError({ headline, detail: hls.failed[0].detail });
  }

  // Video wins: any .mp4 or playlist capture on the page (HLS audio renditions ride as hundreds of .aac/.m4a
  // segments) means no audio is offered.
  if (!onPage.length) {
    const { audioRequests = [] } = await chrome.storage.local.get('audioRequests');
    const audio = audioRequests.find((r) => r.pageUrl === pageUrl);
    if (audio) {
      audioUrl = audio.url;
      capture = audio;
      captureIsAudio = true;
      $('audioUrl').value = audio.url;
      $('audioField').hidden = false;
      return msg('statusAudio');
    }
  }

  // The `.pdf` pathname is the cheap test; else the worker's record of this URL's application/pdf response.
  let known = null;
  if (!isPdfUrl(pageUrl)) {
    const { pdfPages = [] } = await chrome.storage.local.get('pdfPages');
    known = pdfPages.find((e) => e.url === pageUrl.split('#')[0]);
  }
  if (known || isPdfUrl(pageUrl)) {
    if (known?.name) tabTitle = known.name;
    pdfUrl = pageUrl;
    $('pdfUrl').value = pageUrl;
    $('pdfField').hidden = false;
    return msg('statusPdf');
  }
  return msg('statusNothing');
}

// The server's failure body is {error, code, params}; its English `error` rides verbatim.
async function serverError(res) {
  try {
    return (await res.json()).error ?? `HTTP ${res.status}`;
  } catch {
    return `HTTP ${res.status}`;
  }
}

// The general folder's path, read on open; the popup never edits it, the app window's picker does.
async function loadFolder() {
  try {
    const res = await api('/general-folder');
    if (res.ok) generalFolder = (await res.json()).folder;
  } catch {}
  $('folder').value = generalFolder;
  $('folder').title = generalFolder;
}

// The OS picker can't run in this popup (Chrome closes it on the dialog's focus), so the server asks
// the app window to open one; the new folder shows the next time the popup opens.
async function chooseFolder() {
  clearResult();
  try {
    const res = await api('/general-folder/pick', { method: 'POST' });
    if (res.ok) return showResult(msg('pickInApp'), { ok: true });
    const body = await res.json().catch(() => ({}));
    if (body.code === 'folder_picker_unavailable') return showResult(msg('errOpenAppWindow'));
    showResult(msg('errChooseFolder'), { detail: body.error ?? `HTTP ${res.status}` });
  } catch {
    showResult(msg('statusOffline'));
  }
}

// The server's audio mode is opt-in: the key is sent for audio only, never as null.
const mediaKey = () => (captureIsAudio ? { media: 'audio' } : {});

// A disabled button always says why (a tooltip); enabled it has none.
function setSubmitDisabled(disabled, reasonKey) {
  $('submit').disabled = disabled;
  $('submit').title = disabled ? msg(reasonKey) : '';
}

async function startVideo(course, lecture, kind) {
  const endpoint = youtubeUrl ? '/download-youtube' : '/download';
  const payload = youtubeUrl
    ? { url: youtubeUrl, course, lecture, kind }
    : { url: capture.url, headers: capture.headers, course, lecture, kind, ...mediaKey() };
  const res = await api(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) return showResult(msg('errStart'), { detail: await serverError(res) });
  const { target } = await res.json();
  showResult(msg('doneVideo', isolate(target)), { ok: true });
}

async function startGeneralVideo(fileName) {
  const endpoint = youtubeUrl ? '/download-youtube' : '/download';
  const source = youtubeUrl
    ? { url: youtubeUrl }
    : { url: capture.url, headers: capture.headers, ...mediaKey() };
  const res = await api(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...source, dest: 'folder', fileName }),
  });
  if (!res.ok) return showResult(msg('errStart'), { detail: await serverError(res) });
  const body = await res.json();
  showResult(msg('doneGeneralVideo', isolate(body.fileName), isolate(body.folder)), { ok: true });
}

// The service worker fetches and uploads the PDF, so closing this popup never drops it; this page
// only renders the worker's entry for the tab's URL.
const pdfKey = () => `pdf:${pdfUrl}`;

const sizeText = (bytes) => msg('sizeMb', (bytes / (1024 * 1024)).toFixed(1));

function renderPdf(entry) {
  const active = entry?.state === 'downloading' || entry?.state === 'uploading';
  setSubmitDisabled(active, 'tipSending');
  $('submit').textContent = msg(active ? 'btnDownloading' : 'btnDownload');
  if (!entry) return clearResult();
  if (entry.state === 'downloading') {
    const progress = entry.total
      ? `${sizeText(entry.bytes)} / ${sizeText(entry.total)}`
      : sizeText(entry.bytes);
    return showResult(msg('progressPdfDownloading', progress), { neutral: true });
  }
  if (entry.state === 'uploading') {
    return showResult(msg('progressPdfUploading'), { neutral: true });
  }
  showResult(msg(entry.headline, ...(entry.params ?? []).map(isolate)), {
    detail: entry.detail,
    ok: entry.state === 'done',
  });
}

// Shows the current entry and follows the worker's writes to it.
async function trackPdf() {
  const key = pdfKey();
  // Wakes a worker Chrome stopped, so a download it never finished is marked interrupted now.
  chrome.runtime.sendMessage({ type: 'wake' }).catch(() => {});
  // Listen first so a write in the gap is not missed; a late get never overwrites a newer change.
  let changed = false;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'session' || !(key in changes)) return;
    changed = true;
    renderPdf(changes[key].newValue);
  });
  const entry = (await chrome.storage.session.get(key))[key];
  if (!changed) renderPdf(entry);
}

function showNotice(headline, { detail = '', ok = false } = {}) {
  $('noticeHeadline').textContent = headline;
  $('noticeDetail').textContent = detail;
  $('noticeDetail').hidden = !detail;
  $('notice').className = `result ${ok ? 'result--ok' : 'result--danger'}`;
  $('notice').hidden = false;
}

// The received file's notice (green once resolved, red when unsendable; never the name, the box has it)
// and the progress and result beneath the button. A settled entry shows until seen once.
const RECEIVED_TIPS = { rejected: 'tipRejected', done: 'tipAlreadySent', failed: 'tipFailed' };
function renderReceived(entry) {
  if (!entry) return;
  const active = isActiveState(entry.state);
  setSubmitDisabled(
    active || entry.state !== 'ready',
    active ? 'tipSending' : (RECEIVED_TIPS[entry.state] ?? 'tipChecking'),
  );
  $('submit').textContent = msg(
    entry.state === 'downloading' || entry.state === 'uploading' ? 'btnDownloading' : 'btnDownload',
  );
  $('receivedField').hidden = false;
  const nameBox = $('receivedName');
  const noName = !entry.name;
  const failedNoName = noName && entry.state !== 'resolving';
  nameBox.value = failedNoName ? msg('fileNameError') : (entry.name ?? '');
  nameBox.placeholder = noName && !failedNoName ? msg('fileNameChecking') : '';
  nameBox.classList.toggle('control--error', failedNoName);
  nameBox.classList.toggle('control--ltr', !failedNoName);
  if (entry.state === 'resolving') {
    $('notice').hidden = true;
    return clearResult();
  }
  if (entry.state === 'rejected') {
    clearResult();
    showNotice(msg(entry.headline, ...(entry.params ?? []).map(isolate)), { detail: entry.detail });
  } else {
    showNotice(msg('noticeReceived', entry.type), { ok: true });
    if (entry.state === 'ready') clearResult();
    else if (entry.state === 'downloading') {
      const progress = entry.total
        ? `${sizeText(entry.bytes)} / ${sizeText(entry.total)}`
        : sizeText(entry.bytes);
      showResult(msg('progressFileDownloading', isolate(entry.name), progress), { neutral: true });
    } else if (entry.state === 'uploading') {
      showResult(msg('progressFileUploading', isolate(entry.name)), { neutral: true });
    } else {
      showResult(msg(entry.headline, ...(entry.params ?? []).map(isolate)), {
        detail: entry.detail,
        ok: entry.state === 'done',
      });
    }
  }
  if (!active && entry.state !== 'ready' && !entry.seen) {
    chrome.storage.session.set({ [RECEIVED_KEY]: { ...entry, seen: true } }).catch(() => {});
  }
}

// A received file belongs to the tab it was clicked in, on that page (hash ignored).
const receivedInScope = (entry, tab) =>
  !!tab && entry.tabId === tab.id && entry.pageUrl === (tab.url ?? '').split('#')[0];

const isActiveState = (s) => s === 'resolving' || s === 'downloading' || s === 'uploading';

// Follows the worker's writes to the entry; listen first so a write in the gap is not missed.
async function trackReceived(initial, tab) {
  let changed = false;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'session' || !(RECEIVED_KEY in changes)) return;
    const next = changes[RECEIVED_KEY].newValue;
    if (next && !receivedInScope(next, tab)) return;
    changed = true;
    renderReceived(changes[RECEIVED_KEY].newValue);
  });
  if (!changed) renderReceived(initial);
}

// The folder-name form the server's names are matched in: illegal characters dropped, trimmed, and
// case-folded because a Windows folder match ignores case.
const folderKey = (name) => suggestFileName(name).toLowerCase();

// Whether the target lecture already holds files a new video would delete.
function hasContent(courseName, kind, lecture) {
  const course = findCourse(courseName);
  const list = kind === 'recitation' ? course?.recitationsWithContent : course?.lecturesWithContent;
  const key = folderKey(lecture);
  return !!list?.some((name) => folderKey(name) === key);
}

// A right-click audio file replaces the source like a video; any other received file is a material and never warns.
async function receivedReplacesSource() {
  const entry = (await chrome.storage.session.get(RECEIVED_KEY))[RECEIVED_KEY];
  return !!entry?.audio;
}

function showOverwrite(lecture) {
  $('overwriteText').textContent = msg('warnOverwrite', isolate(lecture));
  $('overwrite').hidden = false;
}

function hideOverwrite() {
  $('overwrite').hidden = true;
}

async function confirmOverwrite() {
  hideOverwrite();
  await dispatch($('course').value.trim(), $('lecture').value.trim(), $('fileName').value.trim());
}

function changeLecture() {
  hideOverwrite();
  $('lecture').focus();
}

async function submit(event) {
  event.preventDefault();
  clearResult();
  const course = $('course').value.trim();
  const lecture = $('lecture').value.trim();
  const fileName = $('fileName').value.trim();
  if (mode === 'app' && (!course || !lecture)) return showResult(msg('errMissingTarget'));
  if (mode === 'general' && !received && !fileName) return showResult(msg('errMissingFileName'));

  // An audio or video source replaces the lecture's source, so the target is checked first; materials never warn.
  const replaces =
    !!(youtubeUrl || capture || audioUrl) || (received && (await receivedReplacesSource()));
  if (mode === 'app' && replaces) {
    // Refetch so a long-open popup decides on fresh data; a failure keeps the last list.
    // Disabled across the refetch so a second click or Enter cannot start a second job.
    setSubmitDisabled(true, 'tipSending');
    await loadCourses();
    setSubmitDisabled(false);
    if (hasContent(course, getKind(), lecture)) return showOverwrite(lecture);
  }
  await dispatch(course, lecture, fileName);
}

// Hands the chosen source to the worker (file, PDF) or starts the video job.
async function dispatch(course, lecture, fileName) {
  const kind = getKind();
  if (!youtubeUrl && !capture) {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const message = received
      ? { type: 'downloadFile', mode, course, lecture, kind }
      : {
          type: 'downloadPdf',
          url: pdfUrl,
          tabId: tab?.id ?? null,
          mode,
          course,
          lecture,
          kind,
          fileName,
        };
    try {
      await chrome.runtime.sendMessage(message);
    } catch {
      showResult(msg('statusOffline'));
    }
    return;
  }
  await runVideo(course, lecture, fileName);
}

// Starts the video job; the one place a video request leaves the popup.
async function runVideo(course, lecture, fileName) {
  const btn = $('submit');
  setSubmitDisabled(true, 'tipSending');
  btn.textContent = msg('btnDownloading');
  try {
    if (mode === 'general') await startGeneralVideo(fileName);
    else await startVideo(course, lecture, getKind());
  } catch {
    // fetch() itself threw: the local server is not answering.
    showResult(msg('statusOffline'));
  } finally {
    setSubmitDisabled(false);
    btn.textContent = msg('btnDownload');
  }
}

document.addEventListener('DOMContentLoaded', async () => {
  translateStatic();
  // A right-click file arriving while this tab view is open: reopen on the received view. Registered
  // before any await and gated on viewKnown so it holds when the app is closed and never loops.
  let viewKnown = false;
  let activeTab;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (
      viewKnown &&
      !received &&
      area === 'session' &&
      changes[RECEIVED_KEY]?.newValue?.state === 'resolving' &&
      receivedInScope(changes[RECEIVED_KEY].newValue, activeTab)
    )
      location.reload();
  });
  [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const { popupMode } = await chrome.storage.local.get('popupMode');
  applyMode(popupMode === 'general' ? 'general' : 'app');
  server = await discoverServer();
  if (server.running === false) {
    viewKnown = true;
    return setStatus(msg('statusAppClosed'), true);
  }
  // A received file replaces the source only on its own tab and page; one whose outcome was already
  // seen is dropped, and so is a settled one whose tab left its page. An in-flight one is never dropped.
  let entry = (await chrome.storage.session.get(RECEIVED_KEY))[RECEIVED_KEY];
  if (entry && !isActiveState(entry.state)) {
    const seen = entry.seen && entry.state !== 'ready';
    const origin = seen ? null : await chrome.tabs.get(entry.tabId).catch(() => null);
    if (seen || !origin || !receivedInScope(entry, origin)) {
      chrome.storage.session.remove(RECEIVED_KEY).catch(() => {});
      entry = null;
    }
  }
  if (entry && !receivedInScope(entry, activeTab)) entry = null;
  received = !!entry;
  viewKnown = true;
  if (received) {
    applyMode(mode);
    if (activeTab?.id != null)
      chrome.action.setBadgeText({ tabId: activeTab.id, text: '' }).catch(() => {});
  }
  const [online, status] = await Promise.all([
    loadCourses(),
    received ? '' : loadSource(),
    loadFolder(),
    loadCourseStructure(),
  ]);
  const hasSource = received || !!(youtubeUrl || capture || audioUrl || pdfUrl);
  if (!online) setStatus(msg('statusOffline'), true);
  else setStatus(status, !$('statusDetail').hidden);
  $('status').hidden = received && online;
  $('form').hidden = !hasSource;
  $('fileName').value = suggestFileName(tabTitle);
  for (const el of document.querySelectorAll('input[name="mode"]')) {
    el.addEventListener('change', () => {
      applyMode(el.value);
      clearResult();
      chrome.storage.local.set({ popupMode: el.value });
    });
  }
  $('chooseFolder').addEventListener('click', chooseFolder);
  refreshLectureSuggestions();
  $('course').addEventListener('input', refreshLectureSuggestions);
  for (const el of document.querySelectorAll('input[name="kind"]')) {
    el.addEventListener('change', refreshLectureSuggestions);
  }
  $('form').addEventListener('submit', submit);
  $('overwriteConfirm').addEventListener('click', confirmOverwrite);
  $('overwriteChange').addEventListener('click', changeLecture);
  // Any edit of the target or source drops the warning, so a confirmation never covers another target.
  for (const id of ['course', 'lecture']) $(id).addEventListener('input', hideOverwrite);
  for (const el of document.querySelectorAll('input[name="kind"], input[name="mode"]')) {
    el.addEventListener('change', hideOverwrite);
  }
  if (received) trackReceived(entry, activeTab);
  else if (pdfUrl && !capture && !youtubeUrl) trackPdf();
});
