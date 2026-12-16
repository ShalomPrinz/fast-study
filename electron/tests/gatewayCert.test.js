const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tls = require('node:tls');
const { test } = require('node:test');

const { ensureCert, fingerprint } = require('../gateway/cert');
const { createGateway } = require('../gateway');

/** An in-memory stand-in for the settings store's `gateway_key`. */
function memoryKeyStore() {
  const keyStore = { pem: null, get: () => keyStore.pem, set: (pem) => (keyStore.pem = pem) };
  return keyStore;
}

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'gateway-cert-'));

test('the hand-built certificate parses, is self-signed and spans ten years', () => {
  const dir = tempDir();
  const keyStore = memoryKeyStore();
  try {
    const { key, cert } = ensureCert(dir, keyStore, () => {});
    const x509 = new crypto.X509Certificate(cert);
    assert.equal(x509.subject, 'CN=FastStudy');
    assert.equal(x509.issuer, 'CN=FastStudy');
    assert.ok(x509.verify(x509.publicKey));
    assert.ok(x509.checkPrivateKey(crypto.createPrivateKey(key)));
    assert.ok(new Date(x509.validFrom) < new Date());
    assert.ok(new Date(x509.validTo).getUTCFullYear() >= new Date().getUTCFullYear() + 10);
    assert.deepEqual(
      ensureCert(dir, keyStore, () => {}),
      { key, cert },
    ); // kept, not reissued
    // The key lives only in the key store; the folder holds the public certificate alone.
    assert.equal(keyStore.pem, key);
    assert.deepEqual(fs.readdirSync(dir), ['cert.pem']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a key that will not decrypt, a missing cert.pem or a mismatch reissues the pair', () => {
  const dir = tempDir();
  const keyStore = memoryKeyStore();
  const lines = [];
  const log = (line) => lines.push(line);
  try {
    const first = ensureCert(dir, keyStore, log);
    // The settings store answers null for a key that will not decrypt.
    keyStore.pem = null;
    const second = ensureCert(dir, keyStore, log);
    assert.notEqual(fingerprint(second.cert), fingerprint(first.cert));
    assert.equal(keyStore.pem, second.key);
    assert.equal(fs.readFileSync(path.join(dir, 'cert.pem'), 'utf8'), second.cert);

    fs.rmSync(path.join(dir, 'cert.pem'));
    const third = ensureCert(dir, keyStore, log);
    assert.notEqual(third.key, second.key);

    keyStore.pem = first.key; // a key that does not match cert.pem
    const fourth = ensureCert(dir, keyStore, log);
    assert.notEqual(fourth.key, first.key);
    assert.equal(lines.filter((l) => l.startsWith('issued a new certificate')).length, 4);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('with no key store the gateway writes nothing and neither starts nor opens a pairing', async () => {
  const dir = tempDir();
  const keyStore = {
    get: () => null,
    set: () => {
      throw new Error('secure storage is unavailable on this machine');
    },
  };
  const gw = createGateway({
    dir,
    keyStore,
    secret: 's',
    urls: () => ({}),
    version: '1',
    log: () => {},
  });
  try {
    assert.throws(() => ensureCert(dir, keyStore, () => {}), /secure storage is unavailable/);
    await assert.rejects(gw.openPairing(), /secure storage is unavailable/);
    assert.deepEqual(fs.readdirSync(dir), []);
  } finally {
    gw.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a TLS handshake pinned to the pairing fingerprint succeeds', async () => {
  const dir = tempDir();
  const gw = createGateway({
    dir,
    keyStore: memoryKeyStore(),
    secret: 's',
    urls: () => ({}),
    version: '1',
    log: () => {},
  });
  try {
    const pairing = await gw.openPairing();
    const cert = fs.readFileSync(path.join(dir, 'cert.pem'), 'utf8');
    assert.equal(pairing.fingerprint, fingerprint(cert));
    const peer = await new Promise((resolve, reject) => {
      const socket = tls.connect({
        host: '127.0.0.1',
        port: pairing.port,
        ca: cert,
        checkServerIdentity: (_host, presented) =>
          presented.fingerprint256 === pairing.fingerprint
            ? undefined
            : new Error('fingerprint mismatch'),
      });
      socket.on('secureConnect', () => {
        resolve({
          authorized: socket.authorized,
          fingerprint: socket.getPeerCertificate().fingerprint256,
        });
        socket.destroy();
      });
      socket.on('error', reject);
    });
    assert.deepEqual(peer, { authorized: true, fingerprint: pairing.fingerprint });
  } finally {
    gw.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
