const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// A self-signed EC P-256 certificate built as DER by hand: Node can sign but not issue one, and the
// phone pins its fingerprint, so no chain, SAN or extension is needed (docs/GATEWAY.md).
const ECDSA_SHA256 = '2a8648ce3d040302'; // 1.2.840.10045.4.3.2
const COMMON_NAME = '550403'; // 2.5.4.3
const VALID_YEARS = 10;

function tlv(tag, ...parts) {
  const body = Buffer.concat(parts);
  const n = body.length;
  const len =
    n < 0x80
      ? Buffer.from([n])
      : n < 0x100
        ? Buffer.from([0x81, n])
        : Buffer.from([0x82, n >> 8, n & 0xff]);
  return Buffer.concat([Buffer.from([tag]), len, body]);
}

const seq = (...parts) => tlv(0x30, ...parts);
const oid = (hex) => tlv(0x06, Buffer.from(hex, 'hex'));

/** UTCTime, `YYMMDDHHMMSSZ` — valid through 2049, past any validity this issues. */
function utcTime(date) {
  const iso = date.toISOString(); // 2026-12-16T10:20:30.000Z
  const text =
    iso.slice(2, 4) +
    iso.slice(5, 7) +
    iso.slice(8, 10) +
    iso.slice(11, 13) +
    iso.slice(14, 16) +
    iso.slice(17, 19) +
    'Z';
  return tlv(0x17, Buffer.from(text, 'ascii'));
}

/** `{ keyPem, certPem }` for a fresh key and a certificate issued to and by CN=FastStudy. */
function issue() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const serial = crypto.randomBytes(16);
  serial[0] = (serial[0] & 0x7f) | 0x40; // positive, and no leading zero DER would have to strip
  const name = seq(tlv(0x31, seq(oid(COMMON_NAME), tlv(0x0c, Buffer.from('FastStudy')))));
  const algorithm = seq(oid(ECDSA_SHA256));
  const now = Date.now();
  const until = new Date(now);
  until.setUTCFullYear(until.getUTCFullYear() + VALID_YEARS);
  const tbs = seq(
    tlv(0xa0, tlv(0x02, Buffer.from([2]))),
    tlv(0x02, serial),
    algorithm,
    name,
    seq(utcTime(new Date(now - 86_400_000)), utcTime(until)),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
  );
  const signature = crypto.sign('sha256', tbs, privateKey);
  const der = seq(tbs, algorithm, tlv(0x03, Buffer.from([0]), signature));
  const certPem = `-----BEGIN CERTIFICATE-----\n${der
    .toString('base64')
    .match(/.{1,64}/g)
    .join('\n')}\n-----END CERTIFICATE-----\n`;
  return { keyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }), certPem };
}

/** The stored key and `cert` when they form a pair, else null: a key that is missing or will not
 *  decrypt, a missing or corrupt cert.pem, or a mismatch. */
function stored(key, certFile) {
  if (!key || !fs.existsSync(certFile)) return null;
  try {
    const cert = fs.readFileSync(certFile, 'utf8');
    return new crypto.X509Certificate(cert).checkPrivateKey(crypto.createPrivateKey(key))
      ? { key, cert }
      : null;
  } catch {
    return null;
  }
}

/** The gateway's key (through `keyStore`, never a plaintext file) and certificate (`dir/cert.pem`),
 *  issued and saved as a new pair unless both are present and match. Throws if the key cannot be saved. */
function ensureCert(dir, keyStore, log) {
  const certFile = path.join(dir, 'cert.pem');
  const kept = stored(keyStore.get(), certFile);
  if (kept) return kept;
  const { keyPem, certPem } = issue();
  keyStore.set(keyPem); // first: with no key store this throws and nothing is written
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(certFile, certPem);
  log('issued a new certificate; any paired phone must pair again');
  return { key: keyPem, cert: certPem };
}

const fingerprint = (certPem) => new crypto.X509Certificate(certPem).fingerprint256;

module.exports = { ensureCert, fingerprint, issue };
