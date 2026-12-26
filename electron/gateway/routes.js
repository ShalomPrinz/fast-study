// The allow-list a paired phone may reach, by gateway prefix; anything not listed here is refused.
// The prefix names the gateway's path, the key the `serviceUrls` entry it forwards to.
const SERVICES = { database: 'database', backend: 'backend', downloader: 'downloadServer' };
const LECTURE = ['courses', '{c}', 'lectures', '{l}'];
const FIGURE = /^fig\d+\.(pdf|png|jpe?g|gif)$/;
const PCHARS = /^(?:[A-Za-z0-9\-._~!$&'()*+,;=:@]|%[0-9A-Fa-f]{2})+$/;
// The audio type list is the database's (it answers `audio_type_unsupported`); here only a bare word passes.
const EXT = /^[A-Za-z0-9]{1,10}$/;

const ROUTES = [
  { method: 'GET', service: 'database', segments: ['health'] },
  { method: 'GET', service: 'database', segments: ['tree'] },
  // Every summary of one course at once: the phone's search filters them itself.
  { method: 'GET', service: 'database', segments: ['courses', '{c}', 'summaries'] },
  { method: 'GET', service: 'database', segments: [...LECTURE, 'summary'], lecture: true },
  { method: 'GET', service: 'database', segments: [...LECTURE, 'figures'], lecture: true },
  {
    method: 'GET',
    service: 'database',
    segments: [...LECTURE, 'figures', '{name}'],
    lecture: true,
  },
  {
    method: 'GET',
    service: 'database',
    segments: [...LECTURE, 'files', 'summary.pdf'],
    lecture: true,
  },
  { method: 'PUT', service: 'database', segments: [...LECTURE, 'done'], lecture: true },
  { method: 'DELETE', service: 'database', segments: [...LECTURE, 'done'], lecture: true },
  { method: 'GET', service: 'database', segments: [...LECTURE, 'video', 'check'], lecture: true },
  {
    method: 'GET',
    service: 'database',
    segments: [...LECTURE, 'audio', 'check'],
    lecture: true,
    ext: true,
  },
  // Uploads from the phone: the body streams through unbuffered (a phone video can be GBs).
  {
    method: 'PUT',
    service: 'database',
    segments: [...LECTURE, 'video'],
    lecture: true,
    stream: true,
  },
  {
    method: 'PUT',
    service: 'database',
    segments: [...LECTURE, 'audio'],
    lecture: true,
    ext: true,
    stream: true,
  },
  {
    method: 'POST',
    service: 'database',
    segments: [...LECTURE, 'materials'],
    lecture: true,
    filename: true,
    stream: true,
  },
  { method: 'GET', service: 'database', segments: ['events'] },
  // A materials upload broadcasts nothing; the phone announces it as a `tree` change, as the desktop does.
  { method: 'POST', service: 'database', segments: ['notify'] },
  { method: 'GET', service: 'backend', segments: ['status'] },
  { method: 'POST', service: 'backend', segments: [...LECTURE, 'pipeline'], lecture: true },
  { method: 'POST', service: 'backend', segments: [...LECTURE, 'video-arrived'], lecture: true },
  { method: 'POST', service: 'downloader', segments: ['download-url'] },
  { method: 'GET', service: 'downloader', segments: ['jobs'] },
  { method: 'GET', service: 'downloader', segments: ['events'] },
];

/** A path parameter decoded, or null when it could name anything but one entry: the services decode
 *  %2F before routing, so an encoded separator or dot segment would escape the route. */
function decodeSegment(raw) {
  // RFC 3986 path characters only: a raw `#` or `?` would cut the path the service routes on.
  if (!PCHARS.test(raw)) return null;
  let value;
  try {
    value = decodeURIComponent(raw);
  } catch {
    return null;
  }
  if (value === '' || value === '.' || value === '..' || /[/\\\0]/.test(value)) return null;
  return value;
}

function segmentMatches(pattern, raw) {
  if (!pattern.startsWith('{')) return pattern === raw;
  const value = decodeSegment(raw);
  return value !== null && (pattern !== '{name}' || FIGURE.test(value));
}

/** Whether a query is one the route takes: on a lecture route at most `kind=recitation`, on a
 *  `filename` route one `filename` held to the path-parameter rule, on an `ext` route one bare-word `ext`. */
function queryAllowed(route, query) {
  if (query === '') return true;
  if (!route.lecture) return false;
  const seen = new Set();
  return query.split('&').every((pair) => {
    const [key, value, ...extra] = pair.split('=');
    if (extra.length || seen.has(key)) return false;
    seen.add(key);
    if (key === 'kind') return value === 'recitation';
    if (key === 'ext') return route.ext === true && EXT.test(value ?? '');
    return key === 'filename' && route.filename === true && decodeSegment(value ?? '') !== null;
  });
}

/** `{ key, path, stream? }` for an allowed request — the `serviceUrls` key, the original encoded path
 *  and query to send it, and `stream` when its body pipes through — or null. */
function matchRoute(method, url) {
  if (!url.startsWith('/')) return null;
  const mark = url.indexOf('?');
  const pathname = mark === -1 ? url : url.slice(0, mark);
  const query = mark === -1 ? '' : url.slice(mark + 1);
  const [, prefix, ...rest] = pathname.split('/');
  if (!Object.hasOwn(SERVICES, prefix)) return null;
  const route = ROUTES.find(
    (r) =>
      r.method === method &&
      r.service === prefix &&
      r.segments.length === rest.length &&
      r.segments.every((pattern, i) => segmentMatches(pattern, rest[i])),
  );
  if (!route) return null;
  if (!queryAllowed(route, query)) return null;
  return {
    key: SERVICES[prefix],
    path: `/${rest.join('/')}${query ? `?${query}` : ''}`,
    ...(route.stream && { stream: true }),
  };
}

module.exports = { matchRoute };
