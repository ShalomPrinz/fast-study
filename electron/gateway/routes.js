// The allow-list a paired phone may reach, by gateway prefix; anything not listed here is refused.
// The prefix names the gateway's path, the key the `serviceUrls` entry it forwards to.
const SERVICES = { database: 'database', backend: 'backend', downloader: 'downloadServer' };
const LECTURE = ['courses', '{c}', 'lectures', '{l}'];
const FIGURE = /^fig\d+\.(pdf|png|jpe?g|gif)$/;
const PCHARS = /^(?:[A-Za-z0-9\-._~!$&'()*+,;=:@]|%[0-9A-Fa-f]{2})+$/;

const ROUTES = [
  { method: 'GET', service: 'database', segments: ['health'] },
  { method: 'GET', service: 'database', segments: ['tree'] },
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
  { method: 'GET', service: 'database', segments: ['events'] },
  { method: 'GET', service: 'backend', segments: ['status'] },
  { method: 'POST', service: 'backend', segments: [...LECTURE, 'pipeline'], lecture: true },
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

/** `{ key, path }` for an allowed request — the `serviceUrls` key and the original encoded path and
 *  query to send it — or null. */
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
  if (query !== '' && !(route.lecture && query === 'kind=recitation')) return null;
  return { key: SERVICES[prefix], path: `/${rest.join('/')}${query ? `?${query}` : ''}` };
}

module.exports = { matchRoute };
