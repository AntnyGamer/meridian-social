import http from 'node:http';
import path from 'node:path';
import net from 'node:net';
import type { AppConfig } from './config.js';

/**
 * Applies strict security headers to all HTTP responses.
 */
export function applySecurityHeaders(res: http.ServerResponse, isProd: boolean): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https:",
      "media-src 'self' blob:",
      "connect-src 'self'",
      "font-src 'self' data:",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
    ].join('; ')
  );
  if (isProd) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
}

/**
 * Verifies Origin / Sec-Fetch-Site headers on state-changing API requests (CSRF defense).
 * Allows same-origin requests and requests without Origin (e.g., direct curl/tests).
 */
export function isCsrfAllowed(req: http.IncomingMessage, config: AppConfig): boolean {
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return true;

  const origin = req.headers.origin;
  const secFetchSite = req.headers['sec-fetch-site'];

  if (typeof secFetchSite === 'string' && secFetchSite === 'cross-site') {
    return false;
  }

  if (!origin) {
    // Allow non-browser API clients (or same-origin requests omitting Origin) when Sec-Fetch-Site isn't cross-site.
    return true;
  }

  let parsedOrigin: string;
  try {
    parsedOrigin = new URL(origin).origin;
  } catch {
    return false;
  }

  if (config.trustedOrigins.includes(parsedOrigin)) return true;

  const host = req.headers.host;
  if (host) {
    const proto =
      typeof req.headers['x-forwarded-proto'] === 'string'
        ? req.headers['x-forwarded-proto'].split(',')[0].trim()
        : config.cookieSecure
          ? 'https'
          : 'http';
    if (parsedOrigin === `${proto}://${host}`) return true;
    // Also allow loopback dev origins (e.g. Vite proxy on :5173)
    if (config.nodeEnv !== 'production' && /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(parsedOrigin)) {
      return true;
    }
  }

  return false;
}

/**
 * Sliding-window in-memory rate limiter for auth endpoints and public media routes.
 */
export class RateLimiter {
  private hits = new Map<string, number[]>();
  private maxEntries: number;

  constructor(maxEntries = 10000) {
    this.maxEntries = maxEntries;
  }

  check(key: string, maxRequests: number, windowMs: number, nowMs = Date.now()): {
    allowed: boolean;
    remaining: number;
    retryAfterSec: number;
  } {
    const cutoff = nowMs - windowMs;
    const prev = this.hits.get(key) || [];
    const active = prev.filter((t) => t > cutoff);

    if (active.length >= maxRequests) {
      this.hits.set(key, active);
      const oldest = active[0];
      const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - nowMs) / 1000));
      return { allowed: false, remaining: 0, retryAfterSec };
    }

    active.push(nowMs);
    this.hits.set(key, active);

    // Prevent unbounded memory growth
    if (this.hits.size > this.maxEntries) {
      for (const [k, times] of this.hits.entries()) {
        if (times.length === 0 || times[times.length - 1] <= cutoff) {
          this.hits.delete(k);
        }
      }
    }

    return { allowed: true, remaining: Math.max(0, maxRequests - active.length), retryAfterSec: 0 };
  }

  reset(key: string): void {
    this.hits.delete(key);
  }
}

/**
 * Resolves a filename/key strictly inside `baseDir`, blocking path traversal attacks.
 */
export function safeResolveInside(baseDir: string, relativeName: string): string {
  if (!relativeName || relativeName.includes('\0') || path.isAbsolute(relativeName)) {
    throw new Error('Invalid storage path.');
  }
  const baseResolved = path.resolve(baseDir);
  const full = path.resolve(baseResolved, relativeName);
  const prefix = baseResolved.endsWith(path.sep) ? baseResolved : baseResolved + path.sep;
  if (!full.startsWith(prefix)) {
    throw new Error('Path traversal attempt blocked.');
  }
  return full;
}

/**
 * Sanitizes original upload filename for safe display (never used as disk storage path).
 */
export function sanitizeDisplayFilename(raw: string): string {
  const base = path.basename(raw || 'upload').replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, '_').trim();
  return (base || 'upload').slice(0, 180);
}

export interface DetectedMediaType {
  mimeType: string;
  ext: string;
  kind: 'image' | 'video' | 'document';
}

/**
 * Verifies uploaded file type via magic-byte signatures rather than trusting client Content-Type.
 * Explicitly blocks executable scripts, HTML, and SVG (SVG can carry XSS payloads when served).
 */
export function detectMediaByMagicBytes(header: Buffer, origFilename = ''): DetectedMediaType | null {
  if (header.length < 4) return null;

  // JPEG: FF D8 FF
  if (header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) {
    return { mimeType: 'image/jpeg', ext: '.jpg', kind: 'image' };
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    header.length >= 8 &&
    header[0] === 0x89 &&
    header[1] === 0x50 &&
    header[2] === 0x4e &&
    header[3] === 0x47 &&
    header[4] === 0x0d &&
    header[5] === 0x0a &&
    header[6] === 0x1a &&
    header[7] === 0x0a
  ) {
    return { mimeType: 'image/png', ext: '.png', kind: 'image' };
  }
  // GIF: GIF87a / GIF89a
  if (
    header.length >= 6 &&
    header.subarray(0, 4).toString('ascii') === 'GIF8' &&
    (header[4] === 0x37 || header[4] === 0x39) &&
    header[5] === 0x61
  ) {
    return { mimeType: 'image/gif', ext: '.gif', kind: 'image' };
  }
  // WebP: RIFF....WEBP
  if (
    header.length >= 12 &&
    header.subarray(0, 4).toString('ascii') === 'RIFF' &&
    header.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { mimeType: 'image/webp', ext: '.webp', kind: 'image' };
  }
  // PDF: %PDF-
  if (header.length >= 5 && header.subarray(0, 5).toString('ascii') === '%PDF-') {
    return { mimeType: 'application/pdf', ext: '.pdf', kind: 'document' };
  }
  // MP4 / MOV: ....ftyp<brand>
  if (header.length >= 12 && header.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = header.subarray(8, 12).toString('ascii').toLowerCase();
    if (brand === 'qt  ') {
      return { mimeType: 'video/quicktime', ext: '.mov', kind: 'video' };
    }
    return { mimeType: 'video/mp4', ext: '.mp4', kind: 'video' };
  }
  // WebM / MKV: EBML 1A 45 DF A3
  if (
    header[0] === 0x1a &&
    header[1] === 0x45 &&
    header[2] === 0xdf &&
    header[3] === 0xa3
  ) {
    const lower = origFilename.toLowerCase();
    if (lower.endsWith('.webm') || header.includes(Buffer.from('webm'))) {
      return { mimeType: 'video/webm', ext: '.webm', kind: 'video' };
    }
    return { mimeType: 'video/webm', ext: '.webm', kind: 'video' };
  }

  return null;
}

/**
 * Validates external URLs (user links, Bluesky custom PDS, webhooks) to prevent SSRF against
 * localhost, RFC1918 private networks, link-local metadata endpoints (169.254.169.254), etc.
 */
export function validateExternalHttpsUrl(rawUrl: string, allowHttpLocal = false): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid URL format.');
  }
  if (parsed.protocol !== 'https:' && !(allowHttpLocal && parsed.protocol === 'http:')) {
    throw new Error('Only HTTPS URLs are permitted.');
  }
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!allowHttpLocal) {
    if (
      hostname === 'localhost' ||
      hostname.endsWith('.local') ||
      hostname.endsWith('.internal') ||
      hostname === 'metadata.google.internal'
    ) {
      throw new Error('Private or loopback hostnames are not permitted.');
    }
    const isPrivateIpv4 = (a: number, b: number): boolean =>
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127);

    const ipType = net.isIP(hostname);
    if (ipType === 4) {
      const [a, b] = hostname.split('.').map((p) => Number.parseInt(p, 10));
      if (isPrivateIpv4(a, b)) {
        throw new Error('Private, loopback, or metadata IP addresses are not permitted.');
      }
    } else if (ipType === 6) {
      // WHATWG URL canonicalizes IPv4-mapped IPv6 (e.g. ::ffff:172.16.0.1 -> ::ffff:ac10:1)!
      // Decode both dotted-decimal AND hex forms back to IPv4 octets before checking ranges.
      const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(hostname);
      const mappedDot = /^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
      if (mappedHex) {
        const hi = Number.parseInt(mappedHex[1], 16);
        if (isPrivateIpv4((hi >> 8) & 0xff, hi & 0xff)) {
          throw new Error('Private, loopback, or metadata IPv6-mapped IPv4 addresses are not permitted.');
        }
      } else if (mappedDot) {
        if (isPrivateIpv4(Number.parseInt(mappedDot[1], 10), Number.parseInt(mappedDot[2], 10))) {
          throw new Error('Private, loopback, or metadata IPv6-mapped IPv4 addresses are not permitted.');
        }
      }
      if (
        hostname === '::1' ||
        hostname === '::' ||
        hostname.startsWith('fc') ||
        hostname.startsWith('fd') ||
        hostname.startsWith('fe80')
      ) {
        throw new Error('Private or loopback IPv6 addresses are not permitted.');
      }
    }
  }
  return parsed;
}

/**
 * Redacts potential secrets/tokens from strings before writing to logs or error messages.
 */
const SECRET_PATTERNS: RegExp[] = [
  /Bearer\s+[A-Za-z0-9._~+/=-]+/gi,
  /(?<![a-z_])(access_token|refresh_token|client_secret|app_secret|password|authorization|code|secret|sig)=([^&\s"']+)/gi,
  /("?(?:access_token|refresh_token|client_secret|app_secret|password|authorization|secret|token)"?\s*:\s*")([^"]+)(")/gi,
  /EAA[A-Za-z0-9]{20,}/g,
  /THQ[A-Za-z0-9_-]{20,}/g,
];

export function redactSecrets(input: string): string {
  if (!input) return '';
  let out = input;
  out = out.replace(SECRET_PATTERNS[0], 'Bearer [REDACTED]');
  out = out.replace(SECRET_PATTERNS[1], '$1=[REDACTED]');
  out = out.replace(SECRET_PATTERNS[2], '$1[REDACTED]$3');
  out = out.replace(SECRET_PATTERNS[3], '[REDACTED_META_TOKEN]');
  out = out.replace(SECRET_PATTERNS[4], '[REDACTED_THREADS_TOKEN]');
  return out;
}

function isTrustedProxyPeer(remoteAddr: string | undefined): boolean {
  if (!remoteAddr) return false;
  const addr = remoteAddr.replace(/^::ffff:/, '');
  return (
    addr === '127.0.0.1' ||
    addr === '::1' ||
    addr.startsWith('10.') ||
    addr.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(addr)
  );
}

export function getClientIp(req: http.IncomingMessage): string {
  const peer = req.socket?.remoteAddress;
  if (isTrustedProxyPeer(peer)) {
    const realIp = req.headers['x-real-ip'];
    if (typeof realIp === 'string' && realIp.trim()) {
      return realIp.split(',')[0].trim().slice(0, 64);
    }
    const fwd = req.headers['x-forwarded-for'];
    if (typeof fwd === 'string' && fwd.trim()) {
      return fwd.split(',')[0].trim().slice(0, 64);
    }
  }
  return (peer || 'unknown').slice(0, 64);
}
