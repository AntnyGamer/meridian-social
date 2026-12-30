import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';
import {
  decryptSecret,
  deterministicRkey,
  encryptSecret,
  generatePkce,
  hashPassword,
  signMediaAccess,
  verifyMediaAccess,
  verifyPassword,
} from '../server/crypto.js';
import {
  detectMediaByMagicBytes,
  redactSecrets,
  safeResolveInside,
  validateExternalHttpsUrl,
} from '../server/security.js';

test('AES-256-GCM encryption round-trips and enforces AAD binding', () => {
  const key = crypto.randomBytes(32);
  const wrongKey = crypto.randomBytes(32);
  const secret = 'oauth-refresh-token-value-12345';

  const enc = encryptSecret(secret, key, 'v1', 'acc_1:instagram');
  assert.ok(!enc.includes(secret), 'Ciphertext must not expose plaintext');
  assert.equal(decryptSecret(enc, key, 'acc_1:instagram'), secret);

  assert.throws(() => decryptSecret(enc, key, 'acc_2:instagram'), 'Different AAD must fail GCM authentication');
  assert.throws(() => decryptSecret(enc, wrongKey, 'acc_1:instagram'), 'Wrong key must fail decryption');

  // Tamper ciphertext byte
  const parts = enc.split(':');
  parts[3] = parts[3].slice(0, -2) + (parts[3].endsWith('AA') ? 'BB' : 'AA');
  assert.throws(() => decryptSecret(parts.join(':'), key, 'acc_1:instagram'), 'Tampered ciphertext must fail');
});

test('scrypt password hashing verifies matching password and rejects mismatch', () => {
  const hash = hashPassword('Str0ng!MoralCoalition');
  assert.ok(hash.startsWith('scrypt:'));
  assert.equal(verifyPassword('Str0ng!MoralCoalition', hash), true);
  assert.equal(verifyPassword('wrong-password', hash), false);
});

test('PKCE and deterministic Bluesky rkey are well-formed', () => {
  const pkce = generatePkce();
  assert.ok(pkce.verifier.length >= 43);
  assert.ok(pkce.challenge.length === 43);
  const expected = crypto.createHash('sha256').update(pkce.verifier, 'ascii').digest('base64url');
  assert.equal(pkce.challenge, expected);

  const r1 = deterministicRkey('post_1:bluesky');
  const r2 = deterministicRkey('post_1:bluesky');
  const r3 = deterministicRkey('post_2:bluesky');
  assert.equal(r1, r2);
  assert.notEqual(r1, r3);
});

test('Signed public media URLs enforce expiration and reject tampering', () => {
  const secret = crypto.randomBytes(32);
  const now = 1_750_000_000;
  const sig = signMediaAccess('med_abc', now + 60, secret);
  assert.equal(verifyMediaAccess('med_abc', now + 60, sig, secret, now), true);
  assert.equal(verifyMediaAccess('med_abc', now + 60, sig, secret, now + 120), false, 'Expired must fail');
  assert.equal(verifyMediaAccess('med_xyz', now + 60, sig, secret, now), false, 'Wrong mediaId must fail');
  assert.equal(verifyMediaAccess('med_abc', now + 60, sig.slice(0, -1) + 'X', secret, now), false);
});

test('Path traversal guard blocks escaping base directory', () => {
  const base = path.resolve('/tmp/meridian-media-test');
  assert.ok(safeResolveInside(base, 'ok_file.png').startsWith(base));
  assert.throws(() => safeResolveInside(base, '../../etc/passwd'));
  assert.throws(() => safeResolveInside(base, '/etc/passwd'));
  assert.throws(() => safeResolveInside(base, 'bad\0file.png'));
});

test('SSRF validator rejects loopback, link-local metadata, and private IPs', () => {
  assert.doesNotThrow(() => validateExternalHttpsUrl('https://bsky.social'));
  assert.throws(() => validateExternalHttpsUrl('http://bsky.social'));
  assert.throws(() => validateExternalHttpsUrl('https://127.0.0.1/admin'));
  assert.throws(() => validateExternalHttpsUrl('https://localhost:8080'));
  assert.throws(() => validateExternalHttpsUrl('https://169.254.169.254/latest/meta-data/'));
  assert.throws(() => validateExternalHttpsUrl('https://10.0.0.5/internal'));
  assert.throws(() => validateExternalHttpsUrl('https://192.168.1.1/router'));
  assert.throws(() => validateExternalHttpsUrl('https://[::1]/secret'));
  assert.throws(() => validateExternalHttpsUrl('https://[::ffff:127.0.0.1]/admin'));
  assert.throws(() => validateExternalHttpsUrl('https://[::ffff:172.16.0.1]/internal'));
  assert.throws(() => validateExternalHttpsUrl('https://[::ffff:169.254.169.254]/meta'));
  assert.doesNotThrow(() => validateExternalHttpsUrl('https://[2606:2800:220:1:248:1893:25c8:1946]/'));
});

test('Magic-byte sniffing accepts valid PNG/JPEG/MP4/PDF and blocks SVG/HTML/JS', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46]);
  const mp4 = Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
  const pdf = Buffer.from('%PDF-1.7\n...');
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  const html = Buffer.from('<!doctype html><html><script>alert(1)</script></html>');

  assert.equal(detectMediaByMagicBytes(png, 'a.png')?.mimeType, 'image/png');
  assert.equal(detectMediaByMagicBytes(jpg, 'b.jpg')?.mimeType, 'image/jpeg');
  assert.equal(detectMediaByMagicBytes(mp4, 'c.mp4')?.mimeType, 'video/mp4');
  assert.equal(detectMediaByMagicBytes(pdf, 'd.pdf')?.mimeType, 'application/pdf');
  assert.equal(detectMediaByMagicBytes(svg, 'evil.png'), null);
  assert.equal(detectMediaByMagicBytes(html, 'evil.jpg'), null);
});

test('redactSecrets strips Bearer, query params, JSON secrets, and Meta/Threads tokens without mangling error_code', () => {
  const raw =
    'Authorization: Bearer sk_live_ABCDEF123456; ?error_code=rate_limited&access_token=topsecret&code=oauth_code_1; {"refresh_token":"r_999"}; EAA123456789012345678901234; THQabcde1234567890123456789';
  const cleaned = redactSecrets(raw);
  assert.ok(cleaned.includes('error_code=rate_limited'), 'Non-secret error_code must stay readable');
  assert.ok(!cleaned.includes('oauth_code_1'), 'OAuth code query param must be redacted');
  assert.ok(!cleaned.includes('sk_live_ABCDEF123456'));
  assert.ok(!cleaned.includes('topsecret'));
  assert.ok(!cleaned.includes('r_999'));
  assert.ok(!cleaned.includes('EAA123456789012345678901234'));
  assert.ok(!cleaned.includes('THQabcde1234567890123456789'));
});
