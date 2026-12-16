const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tls = require('node:tls');
const { test } = require('node:test');

const { ensureCert, fingerprint } = require('../gateway/cert');
const { createGateway } = require('../gateway');

test('the hand-built certificate parses, is self-signed and spans ten years', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gateway-cert-'));
  try {
    const { key, cert } = ensureCert(dir, () => {});
    const x509 = new crypto.X509Certificate(cert);
    assert.equal(x509.subject, 'CN=FastStudy');
    assert.equal(x509.issuer, 'CN=FastStudy');
    assert.ok(x509.verify(x509.publicKey));
    assert.ok(x509.checkPrivateKey(crypto.createPrivateKey(key)));
    assert.ok(new Date(x509.validFrom) < new Date());
    assert.ok(new Date(x509.validTo).getUTCFullYear() >= new Date().getUTCFullYear() + 10);
    assert.deepEqual(
      ensureCert(dir, () => {}),
      { key, cert },
    ); // kept, not reissued
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a TLS handshake pinned to the pairing fingerprint succeeds', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gateway-cert-'));
  const gw = createGateway({ dir, secret: 's', urls: () => ({}), version: '1', log: () => {} });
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
