import { redactSecrets } from '../security.js';
import { PlatformError, type RateLimitObservation } from './types.js';

export interface SafeFetchOptions extends RequestInit {
  timeoutMs?: number;
  platformName?: string;
  duplex?: 'half';
}

export interface SafeFetchResult {
  ok: boolean;
  status: number;
  headers: Headers;
  text: string;
  json: unknown;
  retryAfterSec?: number;
  rateLimit?: RateLimitObservation;
}

export function parseRetryAfter(headers: Headers): number | undefined {
  const raw = headers.get('retry-after');
  if (!raw) return undefined;
  const asNum = Number.parseInt(raw, 10);
  if (Number.isFinite(asNum) && asNum >= 0) return asNum;
  const asDate = Date.parse(raw);
  if (!Number.isNaN(asDate)) {
    return Math.max(1, Math.ceil((asDate - Date.now()) / 1000));
  }
  return undefined;
}

export function parseRateLimitHeaders(headers: Headers): RateLimitObservation | undefined {
  const remRaw =
    headers.get('x-ratelimit-remaining') ??
    headers.get('x-rate-limit-remaining') ??
    headers.get('ratelimit-remaining');
  const resetRaw =
    headers.get('x-ratelimit-reset') ??
    headers.get('x-rate-limit-reset') ??
    headers.get('ratelimit-reset');

  if (remRaw === null && resetRaw === null) return undefined;

  const remaining = remRaw !== null ? Number.parseInt(remRaw, 10) : undefined;
  let resetAtUtc: string | undefined;
  if (resetRaw !== null) {
    const n = Number(resetRaw);
    if (Number.isFinite(n)) {
      // Heuristic: > 1e9 is epoch seconds, otherwise delta seconds
      const ms = n > 1_000_000_000 ? n * 1000 : Date.now() + n * 1000;
      resetAtUtc = new Date(ms).toISOString();
    }
  }
  return {
    remaining: Number.isFinite(remaining) ? remaining : undefined,
    resetAtUtc,
  };
}

/**
 * Hardened HTTP client for all social media adapters:
 * - Enforces request timeout (prevents hung workers from locking leases forever)
 * - Parses Retry-After & rate limit headers
 * - Redacts secrets from response snippets before surfacing errors
 */
export async function safeFetch(url: string, options: SafeFetchOptions = {}): Promise<SafeFetchResult> {
  const { timeoutMs = 30_000, platformName = 'Platform API', ...init } = options;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    throw new PlatformError({
      kind: isAbort ? 'ambiguous_timeout' : 'transient',
      code: isAbort ? 'request_timeout' : 'network_error',
      message: isAbort
        ? `${platformName} timed out after ${Math.round(timeoutMs / 1000)}s.`
        : `Network error contacting ${platformName}: ${redactSecrets(err instanceof Error ? err.message : String(err))}`,
      actionableHint: isAbort
        ? 'Check the target platform to verify whether the post appeared before retrying to avoid duplicates.'
        : 'Check server outbound connectivity and DNS; the scheduler will retry automatically with backoff.',
    });
  } finally {
    clearTimeout(timer);
  }

  const text = await res.text();
  let json: unknown = null;
  if (text && (res.headers.get('content-type') || '').includes('json')) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  } else if (text && (text.trim().startsWith('{') || text.trim().startsWith('['))) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }

  return {
    ok: res.ok,
    status: res.status,
    headers: res.headers,
    text: redactSecrets(text).slice(0, 2000),
    json,
    retryAfterSec: parseRetryAfter(res.headers),
    rateLimit: parseRateLimitHeaders(res.headers),
  };
}

export function extractErrorMessage(result: SafeFetchResult, fallback: string): string {
  const j = result.json as Record<string, unknown> | null;
  if (j && typeof j === 'object') {
    if (typeof j.error_description === 'string') return redactSecrets(j.error_description);
    if (typeof j.message === 'string') return redactSecrets(j.message);
    if (typeof j.detail === 'string') return redactSecrets(j.detail);
    if (j.error && typeof j.error === 'object') {
      const errObj = j.error as Record<string, unknown>;
      if (typeof errObj.message === 'string') return redactSecrets(errObj.message);
    }
    if (typeof j.error === 'string') return redactSecrets(j.error);
  }
  return result.text ? result.text.slice(0, 300) : fallback;
}

export function classifyHttpFailure(
  platformName: string,
  res: SafeFetchResult,
  extraHint?: string
): PlatformError {
  const msg = extractErrorMessage(res, `${platformName} returned HTTP ${res.status}`);
  if (res.status === 401) {
    return new PlatformError({
      kind: 'auth_expired',
      code: 'http_401',
      httpStatus: 401,
      message: `${platformName} authentication expired or revoked: ${msg}`,
      actionableHint: extraHint || `Open Accounts and reconnect your ${platformName} account.`,
    });
  }
  if (res.status === 403) {
    return new PlatformError({
      kind: 'policy_blocked',
      code: 'http_403',
      httpStatus: 403,
      message: `${platformName} denied access: ${msg}`,
      actionableHint:
        extraHint ||
        `Verify your ${platformName} app scopes, App Review/audit status, and account permissions.`,
    });
  }
  if (res.status === 429) {
    return new PlatformError({
      kind: 'rate_limited',
      code: 'http_429',
      httpStatus: 429,
      retryAfterSec: res.retryAfterSec ?? 60,
      message: `${platformName} rate limit reached: ${msg}`,
      actionableHint: 'The scheduler will automatically wait for the rate-limit window to reset and retry.',
    });
  }
  if (res.status >= 500) {
    return new PlatformError({
      kind: 'transient',
      code: `http_${res.status}`,
      httpStatus: res.status,
      retryAfterSec: res.retryAfterSec,
      message: `${platformName} server error (${res.status}): ${msg}`,
      actionableHint: 'Temporary platform outage. The scheduler will retry with exponential backoff.',
    });
  }
  return new PlatformError({
    kind: 'validation',
    code: `http_${res.status}`,
    httpStatus: res.status,
    message: `${platformName} rejected the post (${res.status}): ${msg}`,
    actionableHint: extraHint || 'Adjust the post content, media format, or platform options and reschedule.',
  });
}
