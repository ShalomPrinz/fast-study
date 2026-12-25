// Reject path-traversal / separator characters so a name can only ever be a
// single on-disk segment.
function isSingleSegment(name) {
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    !name.includes('/') &&
    !name.includes('\\') &&
    name !== '.' &&
    name !== '..'
  );
}

// Windows rejects these in a path component; device names are reserved with or without an
// extension. Leaves headroom under MAX_PATH.
const ILLEGAL_NAME_CHARS = new Set([
  ...'<>:"/\\|?*',
  ...Array.from({ length: 32 }, (_, c) => String.fromCharCode(c)),
]);
const RESERVED_NAMES = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  ...['COM', 'LPT'].flatMap((p) => [...'123456789¹²³'].map((i) => `${p}${i}`)),
]);
const MAX_NAME_LEN = 80;

// Python's `str.strip()` whitespace, which differs from `trim()` on U+0085 and U+FEFF.
const EDGE_SPACE = /^(?:[^\S\uFEFF]|\x85)+|(?:[^\S\uFEFF]|\x85)+$/g;

const legalPart = (name) =>
  [...name]
    .filter((c) => !ILLEGAL_NAME_CHARS.has(c))
    .join('')
    .replace(EDGE_SPACE, '');

// `_` goes before the first dot: Win32 matches the text before it, trailing spaces stripped.
function defuseReserved(name) {
  const [head] = name.split('.', 1);
  return RESERVED_NAMES.has(head.replace(/ +$/, '').toUpperCase())
    ? `${head}_${name.slice(head.length)}`
    : name;
}

// Port of `database/fs/paths.py::safe_name`, the authority — change one, change the other. Answers
// '' where the Python raises (no legal characters left); `storedName` maps that to null.
function canonicalize(name) {
  // Windows silently strips trailing dots and spaces, which would desync the name from disk.
  // Defuse before the cap (the `_` must not overflow), and again after: a cut inside trailing spaces drops it.
  const cut = [...defuseReserved(legalPart(name))]
    .slice(0, MAX_NAME_LEN)
    .join('')
    .replace(/[. ]+$/, '');
  return defuseReserved(cut);
}

// The spelling the database will store, or null. The segment check MUST run first: `canonicalize`
// drops '/', so 'a/b' would collapse to 'ab' instead of being rejected as traversal.
export function storedName(name) {
  return isSingleSegment(name) ? canonicalize(name) || null : null;
}

// The stored spelling of a target auto named: a zoom split's `.1`/`.2` survives the length budget (the base
// is shortened for it), or both parts would land on one lecture, the second replacing the first.
export function storedTargetName(name) {
  const part = /\.[12]$/.exec(name)?.[0];
  const base = part && storedName(name.slice(0, -part.length));
  if (!base || [...defuseReserved(legalPart(name))].length <= MAX_NAME_LEN) return storedName(name);
  const short = [...base].slice(0, MAX_NAME_LEN - part.length).join('');
  // A cut that bares a device name is stored first, or defusing it would push the part past the cap.
  return storedName(`${defuseReserved(short) === short ? short : storedName(short)}${part}`);
}

// A request our own popup, SPA or peer shaped wrongly: today's English plus the offending field,
// so every body on the wire has the same shape (repo-root `docs/ERROR-CODES.md`).
export function invalidRequest(field, error) {
  return { error, code: 'invalid_request', params: { field } };
}

// null when valid, else the 400 body. kind selects lecture vs Recitations layout.
export function validateKind(kind) {
  if (kind !== 'lecture' && kind !== 'recitation')
    return invalidRequest('kind', `invalid kind: ${kind}`);
  return null;
}
