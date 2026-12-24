const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { app, safeStorage } = require('electron');
const SETTINGS = require('./settingsSchema');

// The renderer's camelCase patch keys → stored fields. Anything else is refused, so a typo in a
// save is an error rather than a silently ignored setting.
const FIELDS = new Map(Object.entries(SETTINGS).map(([field, { key }]) => [key, field]));
// Every field held as safeStorage ciphertext: what a macOS update carries across (docs/UPDATES.md).
const CIPHER_FIELDS = [
  ...Object.keys(SETTINGS).filter((field) => SETTINGS[field].type === 'secret'),
  'token_key',
  'gateway_key',
];

function file() {
  return path.join(app.getPath('userData'), 'settings.json');
}

function load() {
  try {
    const parsed = JSON.parse(fs.readFileSync(file(), 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    // A missing file is the first run; an unreadable one must not stop the app from booting.
    return {};
  }
}

function save(stored) {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(stored, null, 2) + '\n', { mode: 0o600 });
}

// A stored value as the renderer's read view wants it: a non-empty string, or null for "nothing
// stored" — which has to stay distinguishable from a value, since the client owns every default.
function text(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

// A choice field trimmed and lowercased, or null when unset or outside its list — as database/settings.py reads it.
function choice(field, value) {
  const picked = typeof value === 'string' ? value.trim().toLowerCase() : null;
  return SETTINGS[field].choices.includes(picked) ? picked : null;
}

// A stored list of non-empty strings free of `,` `'` CR LF (the comma-join and .env quoting cannot hold them), or null when unset or malformed (`[]` is a value).
function list(value) {
  return isStringList(value) ? value : null;
}

function isStringList(value) {
  return (
    Array.isArray(value) &&
    value.every((v) => typeof v === 'string' && v.trim() !== '' && !/[,'\r\n]/.test(v))
  );
}

function bool(value) {
  return typeof value === 'boolean' ? value : null;
}

// An integer field inside its range, or null when unset or outside it.
function int(field, value) {
  const { min, max } = SETTINGS[field];
  return Number.isInteger(value) && value >= min && value <= max ? value : null;
}

// A stored field as its type reads it, null for "nothing stored".
function readable(field, value) {
  // auto_run passes through as stored: the backend reads an unknown mode as 'full'.
  if (field === 'auto_run') return text(value);
  switch (SETTINGS[field].type) {
    case 'boolean':
      return bool(value);
    case 'flag':
      return value === true;
    case 'integer':
      return int(field, value);
    case 'list':
      return list(value);
    case 'choice':
      return choice(field, value);
    default:
      return text(value);
  }
}

// A refused patch, carrying the error-code contract's `code` and flat `params` (docs/ERROR-CODES.md).
class SettingRefused extends Error {
  constructor(message, code, params) {
    super(message);
    this.code = code;
    this.params = params;
  }
}

function encrypt(value, what = 'the API key') {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error(`secure storage is unavailable on this machine, so ${what} cannot be saved`);
  }
  return safeStorage.encryptString(value).toString('base64');
}

function decrypt(stored) {
  try {
    return safeStorage.decryptString(Buffer.from(stored, 'base64')) || null;
  } catch {
    // A key encrypted under a profile that is gone reads as absent, which the app treats as unset.
    return null;
  }
}

/** The store's read view, in the shape the renderer's `Settings` expects. */
function read() {
  const stored = load();
  const view = {};
  for (const [field, { key, type }] of Object.entries(SETTINGS)) {
    if (type === 'secret') view[`${key}Set`] = Boolean(text(stored[field]));
    else view[key] = readable(field, stored[field]);
  }
  return view;
}

/** Merge a partial settings object into the store and return the read view, or a refusal as
 *  `{ code, params, message }` — a return value because IPC drops an Error's own properties. A patch
 *  that cannot be applied in full is not applied at all: every field is converted before anything
 *  is stored, so a rejected key leaves the file untouched rather than half of the save landing. */
function write(patch) {
  let updates;
  try {
    updates = convert(patch);
  } catch (error) {
    if (!(error instanceof SettingRefused)) throw error;
    return { code: error.code, params: error.params, message: error.message };
  }
  save({ ...load(), ...updates });
  return read();
}

// Each patch key validated into its stored field and value; throws SettingRefused on the first bad one.
// Codes and params are spelled as database/settings.py spells them for the same refusals.
function convert(patch) {
  const updates = {};
  for (const [key, value] of Object.entries(patch ?? {})) {
    const field = FIELDS.get(key);
    if (!field)
      throw new SettingRefused(`unknown setting: ${key}`, 'unknown_setting', { field: key });
    // Null means "leave it alone", so echoing back a read (all-null when unset) blanks nothing.
    if (value === null || value === undefined) continue;
    const { type, choices, min, max } = SETTINGS[field];
    if (type === 'boolean' || type === 'flag') {
      // A bare truth test would let the string "false" store `true`, silently flipping the setting on.
      if (typeof value !== 'boolean') {
        throw new SettingRefused(`${key} must be a boolean`, 'setting_must_be_boolean', {
          field: key,
        });
      }
      updates[field] = value;
    } else if (type === 'list') {
      if (!isStringList(value)) {
        throw new SettingRefused(
          `${key} must be a list of non-empty strings`,
          'setting_must_be_string_list',
          { field: key },
        );
      }
      updates[field] = value.map((v) => v.trim());
    } else if (type === 'integer') {
      if (!Number.isInteger(value)) {
        throw new SettingRefused(`${key} must be an integer`, 'setting_must_be_integer', {
          field: key,
        });
      }
      if (value < min || value > max) {
        throw new SettingRefused(
          `${key} must be between ${min} and ${max}`,
          'setting_out_of_range',
          { field: key, min, max },
        );
      }
      updates[field] = value;
    } else {
      if (typeof value !== 'string') {
        throw new SettingRefused(`${key} must be a string`, 'setting_must_be_string', {
          field: key,
        });
      }
      if (type === 'choice') {
        const picked = value.trim().toLowerCase();
        if (!choices.includes(picked)) {
          throw new SettingRefused(
            `${key} must be one of ${choices.join(', ')}`,
            'setting_invalid_choice',
            { field: key, value: value.trim() },
          );
        }
        updates[field] = picked;
      } else {
        updates[field] = type === 'secret' ? encrypt(value) : value.trim();
      }
    }
  }
  return updates;
}

/** The settings half of every child's environment: each stored value under the env var its owning
 *  service reads. Decrypted here and passed at spawn, so no key is ever written to a command line. */
function serviceEnv() {
  const stored = load();
  const env = {};
  for (const [field, { env: name, type, owner }] of Object.entries(SETTINGS)) {
    if (owner === 'launcher' || owner === 'window') continue;
    if (type === 'secret') {
      const value = text(stored[field]) && decrypt(stored[field]);
      if (value) env[name] = value;
      continue;
    }
    const value = readable(field, stored[field]);
    if (value === null) continue;
    // The empty list is the literal `none`, because a blank env value reads as unset.
    env[name] = type === 'list' ? value.join(',') || 'none' : String(value);
  }
  return env;
}

/** The 32-byte key `auto` encrypts its Moodle token with, as standard base64, or null with no key
 *  store. Generated once and kept as safeStorage ciphertext in `token_key`; one that no longer
 *  decrypts is replaced, which orphans the token it protected. `regenerated` flags that replacement. */
function tokenKey() {
  if (!safeStorage.isEncryptionAvailable()) return { key: null, regenerated: false };
  const stored = load();
  const existing = text(stored.token_key) && decrypt(stored.token_key);
  if (existing) return { key: existing, regenerated: false };
  const key = randomBytes(32).toString('base64');
  save({ ...stored, token_key: encrypt(key) });
  return { key, regenerated: Boolean(stored.token_key) };
}

/** The phone gateway's TLS private key as PEM, or null when none is stored, it will not decrypt, or
 *  there is no key store; the gateway then issues a new one (docs/GATEWAY.md). */
function gatewayKey() {
  if (!safeStorage.isEncryptionAvailable()) return null;
  const stored = load();
  return (text(stored.gateway_key) && decrypt(stored.gateway_key)) || null;
}

/** Keep the gateway's private key as safeStorage ciphertext in `gateway_key`; throws with no key
 *  store, so the key never reaches disk in plaintext. */
function saveGatewayKey(pem) {
  save({ ...load(), gateway_key: encrypt(pem, 'the phone gateway key') });
}

/** Every safeStorage-held field in plaintext by field name; empty with nothing stored. Throws when a
 *  stored field will not decrypt (a denied prompt, no key store): that is not "nothing stored". */
function secrets() {
  const stored = load();
  const plain = {};
  const failed = [];
  for (const field of CIPHER_FIELDS) {
    if (!text(stored[field])) continue;
    const value = decrypt(stored[field]);
    if (value) plain[field] = value;
    else failed.push(field);
  }
  if (failed.length) throw new Error(`stored ${failed.join(', ')} will not decrypt`);
  return plain;
}

/** Throw unless `adopt` can start: the settings file is absent or parses, and its folder is writable.
 *  `load()` reads a corrupt file as empty, which `adopt` would then overwrite. Touches no Keychain item. */
function checkAdoptable() {
  try {
    JSON.parse(fs.readFileSync(file(), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT')
      throw new Error(`the settings file is unreadable: ${error.message}`);
  }
  const dir = path.dirname(file());
  fs.mkdirSync(dir, { recursive: true });
  fs.accessSync(dir, fs.constants.W_OK);
}

/** Re-encrypt handed-over plaintext under this build's key store in one save, and answer the fields
 *  kept. A ciphertext field the handoff lacks is removed: its key is gone, so it can never be read. */
function adopt(plain) {
  const stored = load();
  const kept = [];
  for (const field of CIPHER_FIELDS) {
    delete stored[field];
    if (!text(plain[field])) continue;
    stored[field] = encrypt(plain[field]);
    kept.push(field);
  }
  save(stored);
  return kept;
}

module.exports = {
  adopt,
  checkAdoptable,
  file,
  gatewayKey,
  read,
  saveGatewayKey,
  secrets,
  serviceEnv,
  tokenKey,
  write,
};
