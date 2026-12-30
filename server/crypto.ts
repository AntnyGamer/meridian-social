import crypto from 'node:crypto';

const ALGO = 'aes-256-gcm';
const IV_LEN = 12;
const AUTH_TAG_LEN = 16;

/**
 * Encrypts sensitive strings (OAuth access/refresh tokens, PKCE verifiers, app passwords)
 * using AES-256-GCM with optional Additional Authenticated Data (AAD) bound to the record.
 * Format: `v1:<iv_b64>:<tag_b64>:<ciphertext_b64>`
 */
export function encryptSecret(plaintext: string, key: Buffer, keyId = 'v1', aad = ''): string {
  if (key.length !== 32) {
    throw new Error('Encryption key must be exactly 32 bytes.');
  }
  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv(ALGO, key, iv, { authTagLength: AUTH_TAG_LEN });
  if (aad) {
    cipher.setAAD(Buffer.from(aad, 'utf8'));
  }
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${keyId}:${iv.toString('base64url')}:${tag.toString('base64url')}:${ct.toString('base64url')}`;
}

export function decryptSecret(payload: string, key: Buffer, aad = ''): string {
  if (key.length !== 32) {
    throw new Error('Encryption key must be exactly 32 bytes.');
  }
  const parts = payload.split(':');
  if (parts.length !== 4) {
    throw new Error('Invalid encrypted secret format.');
  }
  const [, ivB64, tagB64, ctB64] = parts;
  const iv = Buffer.from(ivB64, 'base64url');
  const tag = Buffer.from(tagB64, 'base64url');
  const ct = Buffer.from(ctB64, 'base64url');
  if (iv.length !== IV_LEN || tag.length !== AUTH_TAG_LEN) {
    throw new Error('Malformed encrypted secret envelope.');
  }
  const decipher = crypto.createDecipheriv(ALGO, key, iv, { authTagLength: AUTH_TAG_LEN });
  if (aad) {
    decipher.setAAD(Buffer.from(aad, 'utf8'));
  }
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}

/**
 * Password hashing via Node built-in scrypt (memory-hard, zero native dependencies).
 * Format: `scrypt:<N>:<r>:<p>:<salt_b64url>:<hash_b64url>`
 */
export function hashPassword(password: string): string {
  const N = 16384;
  const r = 8;
  const p = 1;
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(password, salt, 64, { N, r, p, maxmem: 64 * 1024 * 1024 });
  return `scrypt:${N}:${r}:${p}:${salt.toString('base64url')}:${derived.toString('base64url')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(':');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const N = Number.parseInt(parts[1], 10);
  const r = Number.parseInt(parts[2], 10);
  const p = Number.parseInt(parts[3], 10);
  if (!Number.isFinite(N) || !Number.isFinite(r) || !Number.isFinite(p)) return false;
  const salt = Buffer.from(parts[4], 'base64url');
  const expected = Buffer.from(parts[5], 'base64url');
  if (salt.length < 8 || expected.length !== 64) return false;
  try {
    const actual = crypto.scryptSync(password, salt, 64, { N, r, p, maxmem: 64 * 1024 * 1024 });
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function randomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function sha256Hex(input: string | Buffer): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function generateId(prefix = ''): string {
  const id = crypto.randomUUID();
  return prefix ? `${prefix}_${id}` : id;
}

/**
 * Generates OAuth 2.0 PKCE code_verifier & S256 code_challenge.
 */
export function generatePkce(): { verifier: string; challenge: string } {
  const verifier = crypto.randomBytes(48).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier, 'ascii').digest('base64url');
  return { verifier, challenge };
}

/**
 * Generates a short-lived HMAC-SHA256 signed URL parameter set so Meta/Threads/TikTok/Pinterest
 * servers can fetch a single specific media asset without exposing the Media Library publicly.
 */
export function signMediaAccess(mediaId: string, expiresAtEpochSec: number, secret: Buffer): string {
  const payload = `${mediaId}.${expiresAtEpochSec}`;
  return crypto.createHmac('sha256', secret).update(payload, 'utf8').digest('base64url');
}

export function verifyMediaAccess(
  mediaId: string,
  expiresAtEpochSec: number,
  signature: string,
  secret: Buffer,
  nowEpochSec = Math.floor(Date.now() / 1000)
): boolean {
  if (!Number.isFinite(expiresAtEpochSec) || expiresAtEpochSec < nowEpochSec) return false;
  const expected = signMediaAccess(mediaId, expiresAtEpochSec, secret);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signature, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function timingSafeStringEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

/**
 * Deterministic Bluesky ATProto TID-safe record key (rkey) derived from an idempotency key.
 * Helps prevent duplicate posts on retry.
 */
export function deterministicRkey(idempotencyKey: string): string {
  const digest = crypto.createHash('sha256').update(idempotencyKey).digest('hex');
  // ATProto rkey allows [A-Za-z0-9._:~-] up to 512 chars; prefix avoids reserved words.
  return `ms-${digest.slice(0, 28)}`;
}
