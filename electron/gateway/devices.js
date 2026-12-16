const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// `devices.json`: the saved port and every paired device, its token kept only as a sha256 hash.
const SEEN_PERSIST_MS = 60_000;

const hashToken = (token) => crypto.createHash('sha256').update(token).digest();

/** The devices store under `dir`; `lastSeen` lives in memory and is written at most once a minute. */
function openDevices(dir, log) {
  const file = path.join(dir, 'devices.json');
  let state = { port: null, devices: [] };
  try {
    const read = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Array.isArray(read?.devices)) state = read;
    else log('devices.json malformed, starting with none');
  } catch (error) {
    if (error.code !== 'ENOENT')
      log(`devices.json unreadable, starting with none: ${error.message}`);
  }
  const saved = new Map(state.devices.map((d) => [d.id, d.lastSeen]));

  // Temp + rename, so a crash mid-write never leaves a half file that forgets every phone.
  function save() {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(state, null, 2));
    fs.renameSync(`${file}.tmp`, file);
    for (const d of state.devices) saved.set(d.id, d.lastSeen);
  }

  return {
    get port() {
      return state.port;
    },
    setPort(port) {
      state.port = port;
      save();
    },
    count: () => state.devices.length,
    list: () =>
      state.devices.map(({ id, name, pairedAt, lastSeen }) => ({ id, name, pairedAt, lastSeen })),

    /** A new device and its token; the token is returned once and never stored. */
    add(name) {
      const token = crypto.randomBytes(32).toString('hex');
      const now = Date.now();
      const device = {
        id: crypto.randomUUID(),
        name,
        tokenHash: hashToken(token).toString('hex'),
        pairedAt: now,
        lastSeen: now,
      };
      state.devices.push(device);
      save();
      return { deviceId: device.id, token };
    },

    remove(id) {
      const before = state.devices.length;
      state.devices = state.devices.filter((d) => d.id !== id);
      if (state.devices.length === before) return false;
      saved.delete(id);
      save();
      return true;
    },

    /** The device a bearer token belongs to, or null; every hash is compared in constant time. */
    authenticate(token) {
      const given = hashToken(token);
      return (
        state.devices.find((d) => crypto.timingSafeEqual(given, Buffer.from(d.tokenHash, 'hex'))) ??
        null
      );
    },

    touch(device) {
      device.lastSeen = Date.now();
      if (device.lastSeen - (saved.get(device.id) ?? 0) >= SEEN_PERSIST_MS) save();
    },
  };
}

module.exports = { openDevices };
