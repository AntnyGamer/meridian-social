import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';

export type NodeEnv = 'development' | 'production' | 'test';

export interface AppConfig {
  appName: string;
  nodeEnv: NodeEnv;
  host: string;
  port: number;
  publicBaseUrl: string;
  dataDir: string;
  dbPath: string;
  mediaDir: string;
  backupDir: string;
  maxUploadBytes: number;
  encryptionKey: Buffer;
  encryptionKeyId: string;
  sessionSecret: Buffer;
  mediaSigningSecret: Buffer;
  cookieSecure: boolean;
  authDisabled: boolean;
  trustedOrigins: string[];
  schedulerEnabled: boolean;
  schedulerPollMs: number;
  schedulerMaxConcurrency: number;
  analyticsSyncIntervalMs: number;
  tokenRefreshIntervalMs: number;
  maxRetryAttempts: number;
  notificationWebhookUrl: string;
  platforms: {
    blueskyPdsDefault: string;
    googleClientId: string;
    googleClientSecret: string;
    youtubeAnalyticsEnabled: boolean;
    metaAppId: string;
    metaAppSecret: string;
    metaGraphVersion: string;
    instagramAppId: string;
    instagramAppSecret: string;
    threadsAppId: string;
    threadsAppSecret: string;
    threadsGraphVersion: string;
    linkedinClientId: string;
    linkedinClientSecret: string;
    linkedinApiVersion: string;
    linkedinOrgEnabled: boolean;
    redditClientId: string;
    redditClientSecret: string;
    redditUserAgent: string;
    tiktokClientKey: string;
    tiktokClientSecret: string;
    tiktokAudited: boolean;
    pinterestAppId: string;
    pinterestAppSecret: string;
    pinterestEnv: 'sandbox' | 'production';
  };
}

function loadEnvFile(filePath: string): void {
  if (!fs.existsSync(filePath)) return;
  const raw = fs.readFileSync(filePath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

function parseBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === '') return fallback;
  const norm = value.trim().toLowerCase();
  return norm === '1' || norm === 'true' || norm === 'yes';
}

function parseIntClamped(value: string | undefined, fallback: number, min: number, max: number): number {
  if (!value) return fallback;
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function parseSecretKey(raw: string | undefined, envName: string, isProd: boolean, devFile?: string): Buffer {
  if (raw && raw.trim().length > 0) {
    const trimmed = raw.trim();
    // Accept 64-char hex or base64 encoding 32 bytes; otherwise derive via SHA-256 only if >= 32 chars
    if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
      return Buffer.from(trimmed, 'hex');
    }
    const asB64 = Buffer.from(trimmed, 'base64');
    if (asB64.length === 32) {
      return asB64;
    }
    if (trimmed.length >= 32) {
      return crypto.createHash('sha256').update(trimmed, 'utf8').digest();
    }
    throw new Error(`${envName} must be at least 32 bytes (base64, hex, or 32+ character string).`);
  }

  if (isProd) {
    throw new Error(
      `Missing required secret ${envName} in production. Generate one with: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`
    );
  }

  // In development/test, persist a local random key under dataDir so restarts can still decrypt tokens.
  if (devFile) {
    const dir = path.dirname(devFile);
    fs.mkdirSync(dir, { recursive: true });
    if (fs.existsSync(devFile)) {
      const existing = fs.readFileSync(devFile, 'utf8').trim();
      const buf = Buffer.from(existing, 'base64');
      if (buf.length === 32) return buf;
    }
    const generated = crypto.randomBytes(32);
    fs.writeFileSync(devFile, generated.toString('base64'), { mode: 0o600 });
    return generated;
  }

  return crypto.randomBytes(32);
}

export function loadConfig(overrides: Partial<Record<string, string>> = {}): AppConfig {
  loadEnvFile(path.resolve(process.cwd(), '.env'));
  const env = (key: string): string | undefined =>
    overrides[key] !== undefined ? overrides[key] : process.env[key];

  const rawEnv = (env('NODE_ENV') || 'development').toLowerCase();
  const nodeEnv: NodeEnv =
    rawEnv === 'production' ? 'production' : rawEnv === 'test' ? 'test' : 'development';
  const isProd = nodeEnv === 'production';

  const dataDir = path.resolve(env('DATA_DIR') || './data');
  const dbPath = path.resolve(env('DB_PATH') || path.join(dataDir, 'meridian.sqlite'));
  const mediaDir = path.resolve(env('MEDIA_DIR') || path.join(dataDir, 'media'));
  const backupDir = path.resolve(env('BACKUP_DIR') || path.join(dataDir, 'backups'));

  const host = env('HOST') || '127.0.0.1';
  const isLoopbackHost = host === '127.0.0.1' || host === '::1' || host === 'localhost';
  const authDisabled = parseBool(env('DISABLE_AUTH'), nodeEnv === 'development' && isLoopbackHost);
  if (authDisabled && (isProd || !isLoopbackHost)) {
    throw new Error(
      'DISABLE_AUTH=true is only permitted for local desktop use (NODE_ENV!=production and HOST bound to 127.0.0.1/localhost). Keep authentication enabled on public servers.'
    );
  }
  const port = parseIntClamped(env('PORT'), 4100, 1, 65535);
  const publicBaseUrl = (env('PUBLIC_BASE_URL') || `http://127.0.0.1:${port}`).replace(/\/+$/, '');

  const keysDir = path.join(dataDir, '.dev-keys');
  const usePersistedDevKeys = nodeEnv === 'development';

  const encryptionKey = parseSecretKey(
    env('ENCRYPTION_KEY'),
    'ENCRYPTION_KEY',
    isProd,
    usePersistedDevKeys ? path.join(keysDir, 'encryption.key') : undefined
  );
  const sessionSecret = parseSecretKey(
    env('SESSION_SECRET'),
    'SESSION_SECRET',
    isProd,
    usePersistedDevKeys ? path.join(keysDir, 'session.key') : undefined
  );
  const mediaSigningSecret = parseSecretKey(
    env('MEDIA_SIGNING_SECRET'),
    'MEDIA_SIGNING_SECRET',
    isProd,
    usePersistedDevKeys ? path.join(keysDir, 'media.key') : undefined
  );

  const trustedOriginsRaw = env('TRUSTED_ORIGINS') || '';
  const trustedOrigins = Array.from(
    new Set(
      [publicBaseUrl, ...trustedOriginsRaw.split(',').map((s) => s.trim())]
        .filter(Boolean)
        .map((s) => {
          try {
            return new URL(s).origin;
          } catch {
            return '';
          }
        })
        .filter(Boolean)
    )
  );

  const metaAppId = env('META_APP_ID') || '';
  const metaAppSecret = env('META_APP_SECRET') || '';
  const pinterestEnvRaw = (env('PINTEREST_ENV') || 'sandbox').toLowerCase();

  return {
    appName: env('APP_NAME') || 'TMC Social',
    nodeEnv,
    host,
    port,
    publicBaseUrl,
    dataDir,
    dbPath,
    mediaDir,
    backupDir,
    maxUploadBytes: parseIntClamped(env('MAX_UPLOAD_MB'), 512, 1, 4096) * 1024 * 1024,
    encryptionKey,
    encryptionKeyId: 'v1',
    sessionSecret,
    mediaSigningSecret,
    cookieSecure: parseBool(env('COOKIE_SECURE'), isProd),
    authDisabled,
    trustedOrigins,
    schedulerEnabled: parseBool(env('SCHEDULER_ENABLED'), nodeEnv !== 'test'),
    schedulerPollMs: parseIntClamped(env('SCHEDULER_POLL_MS'), 15000, 1000, 300000),
    schedulerMaxConcurrency: parseIntClamped(env('SCHEDULER_MAX_CONCURRENCY'), 3, 1, 10),
    analyticsSyncIntervalMs: parseIntClamped(env('ANALYTICS_SYNC_INTERVAL_MS'), 21600000, 60000, 86400000),
    tokenRefreshIntervalMs: parseIntClamped(env('TOKEN_REFRESH_INTERVAL_MS'), 21600000, 60000, 86400000),
    maxRetryAttempts: parseIntClamped(env('MAX_RETRY_ATTEMPTS'), 5, 1, 10),
    notificationWebhookUrl: (env('NOTIFICATION_WEBHOOK_URL') || '').trim(),
    platforms: {
      blueskyPdsDefault: (env('BLUESKY_PDS_DEFAULT') || 'https://bsky.social').replace(/\/+$/, ''),
      googleClientId: (env('GOOGLE_CLIENT_ID') || '').trim(),
      googleClientSecret: (env('GOOGLE_CLIENT_SECRET') || '').trim(),
      youtubeAnalyticsEnabled: parseBool(env('YOUTUBE_ANALYTICS_ENABLED'), true),
      metaAppId: metaAppId.trim(),
      metaAppSecret: metaAppSecret.trim(),
      metaGraphVersion: (env('META_GRAPH_VERSION') || 'v24.0').trim(),
      instagramAppId: (env('INSTAGRAM_APP_ID') || metaAppId).trim(),
      instagramAppSecret: (env('INSTAGRAM_APP_SECRET') || metaAppSecret).trim(),
      threadsAppId: (env('THREADS_APP_ID') || '').trim(),
      threadsAppSecret: (env('THREADS_APP_SECRET') || '').trim(),
      threadsGraphVersion: (env('THREADS_GRAPH_VERSION') || 'v1.0').trim(),
      linkedinClientId: (env('LINKEDIN_CLIENT_ID') || '').trim(),
      linkedinClientSecret: (env('LINKEDIN_CLIENT_SECRET') || '').trim(),
      linkedinApiVersion: (env('LINKEDIN_API_VERSION') || '202610').trim(),
      linkedinOrgEnabled: parseBool(env('LINKEDIN_ORG_ENABLED'), false),
      redditClientId: (env('REDDIT_CLIENT_ID') || '').trim(),
      redditClientSecret: (env('REDDIT_CLIENT_SECRET') || '').trim(),
      redditUserAgent: (env('REDDIT_USER_AGENT') || 'web:tmc-social:v1.0 (by /u/unconfigured)').trim(),
      tiktokClientKey: (env('TIKTOK_CLIENT_KEY') || '').trim(),
      tiktokClientSecret: (env('TIKTOK_CLIENT_SECRET') || '').trim(),
      tiktokAudited: parseBool(env('TIKTOK_AUDITED'), false),
      pinterestAppId: (env('PINTEREST_APP_ID') || '').trim(),
      pinterestAppSecret: (env('PINTEREST_APP_SECRET') || '').trim(),
      pinterestEnv: pinterestEnvRaw === 'production' ? 'production' : 'sandbox',
    },
  };
}
