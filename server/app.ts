import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import type { AppConfig } from './config.js';
import type { Db } from './db.js';
import {
  authenticateUser,
  buildSessionCookie,
  changeUserPassword,
  clearSessionCookie,
  createSession,
  createUser,
  ensureLocalOwnerUser,
  getSessionUser,
  hasAnyUser,
  revokeSession,
} from './auth.js';
import { seedDefaultWorkspaces } from './db.js';
import { generateId, verifyMediaAccess } from './crypto.js';
import {
  applySecurityHeaders,
  getClientIp,
  isCsrfAllowed,
  RateLimiter,
  redactSecrets,
  safeResolveInside,
} from './security.js';
import { isValidTimeZone } from './timezone.js';
import {
  getMediaFilePath,
  handleMultipartUpload,
  safeUnlink,
  serializeMediaAsset,
  type MediaAssetRecord,
} from './media.js';
import { computeWorkspaceAnalytics } from './analytics.js';
import {
  createDatabaseSnapshot,
  exportAnalyticsCsv,
  exportPostsCsv,
  exportWorkspaceJson,
  listBackupSnapshots,
} from './backup.js';
import { logActivity } from './notify.js';
import { ALL_PLATFORM_IDS, PLATFORM_ADAPTERS } from './platforms/registry.js';
import { recomputeParentPostStatus, type Scheduler } from './scheduler.js';
import {
  HttpError,
  readJsonBody,
  requireAuth,
  requireWorkspace,
  sendError,
  sendJson,
  sendText,
  streamFile,
  type RouteContext,
} from './httpUtil.js';
import { handleAccountsRoutes, handleOAuthCallback } from './routes/accounts.js';
import { handlePostsRoutes } from './routes/posts.js';
import { handleMcpRequest } from './mcp.js';

const STATIC_MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

export function createAppServer(db: Db, config: AppConfig, scheduler: Scheduler): http.Server {
  const authLimiter = new RateLimiter();
  const localOwner = config.authDisabled ? ensureLocalOwnerUser(db) : null;
  const webDistDir = path.resolve(process.cwd(), 'dist', 'web');

  const serveStatic = (req: http.IncomingMessage, res: http.ServerResponse, pathname: string) => {
    if (!fs.existsSync(webDistDir)) {
      sendText(
        res,
        200,
        '<h1>TMC Social API running</h1><p>Build the frontend with <code>npm run build:web</code> or run Vite dev server.</p>',
        'text/html; charset=utf-8'
      );
      return;
    }

    const reqPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    let fullPath: string;
    try {
      fullPath = safeResolveInside(webDistDir, reqPath);
    } catch {
      sendError(res, 400, 'Invalid path.');
      return;
    }

    if (!fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
      // SPA fallback to index.html for client-side routes
      fullPath = path.join(webDistDir, 'index.html');
    }

    const ext = path.extname(fullPath).toLowerCase();
    const mime = STATIC_MIME[ext] || 'application/octet-stream';
    const isIndex = fullPath.endsWith('index.html');
    const isHashedAsset = fullPath.includes(`${path.sep}assets${path.sep}`);
    res.writeHead(200, {
      'Content-Type': mime,
      'Cache-Control': isIndex
        ? 'no-cache'
        : isHashedAsset
          ? 'public, max-age=31536000, immutable'
          : 'public, max-age=86400',
    });
    if ((req.method || 'GET').toUpperCase() === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(fullPath).pipe(res);
  };

  const handleApi = async (ctx: RouteContext): Promise<void> => {
    const { pathname, method, res, req } = ctx;

    // 1. Health check (public, lightweight for Docker/uptime monitors)
    if (pathname === '/api/health' && method === 'GET') {
      const mem = process.memoryUsage();
      const hb = db.get<{ updated_at: string }>(`SELECT updated_at FROM scheduler_state WHERE key='last_heartbeat'`);
      const dbOk = Boolean(db.get('SELECT 1 AS ok'));
      sendJson(res, dbOk ? 200 : 503, {
        status: dbOk ? 'ok' : 'degraded',
        app: config.appName,
        uptimeSec: Math.floor(process.uptime()),
        memoryRssMb: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
        heapUsedMb: Math.round((mem.heapUsed / 1024 / 1024) * 10) / 10,
        schedulerEnabled: config.schedulerEnabled,
        schedulerLastHeartbeat: hb?.updated_at ?? null,
      });
      return;
    }

    // 2. Expiring HMAC-signed public media pull endpoint (for Instagram, Threads, Pinterest, TikTok URL pull)
    const pubMediaMatch = /^\/api\/media\/public\/([^/]+)$/.exec(pathname);
    if (pubMediaMatch && (method === 'GET' || method === 'HEAD')) {
      const mediaId = decodeURIComponent(pubMediaMatch[1]);
      const exp = Number.parseInt(ctx.url.searchParams.get('exp') || '0', 10);
      const sig = ctx.url.searchParams.get('sig') || '';
      if (!verifyMediaAccess(mediaId, exp, sig, config.mediaSigningSecret)) {
        const ip = getClientIp(req);
        const rl = authLimiter.check(`pubmedia:${ip}`, 30, 60_000);
        sendError(res, rl.allowed ? 403 : 429, rl.allowed ? 'Invalid or expired media signature.' : 'Too many invalid media requests.');
        return;
      }
      const asset = db.get<MediaAssetRecord>('SELECT * FROM media_assets WHERE id = ?', mediaId);
      if (!asset) {
        sendError(res, 404, 'Media asset not found.');
        return;
      }
      streamFile(req, res, getMediaFilePath(config, asset), asset.mime_type);
      return;
    }

    // 3. OAuth callback (state-protected, single-use)
    const oauthCbMatch = /^\/api\/oauth\/callback\/([a-z]+)$/.exec(pathname);
    if (oauthCbMatch && method === 'GET') {
      await handleOAuthCallback(ctx, oauthCbMatch[1]);
      return;
    }

    // 4. CSRF check for all state-changing API requests
    if (!isCsrfAllowed(req, config)) {
      throw new HttpError(403, 'Cross-site request blocked.');
    }

    // 5. Auth routes
    if (pathname === '/api/auth/status' && method === 'GET') {
      sendJson(res, 200, {
        appName: config.appName,
        initialized: config.authDisabled ? true : hasAnyUser(db),
        authenticated: config.authDisabled ? true : Boolean(ctx.user),
        authDisabled: config.authDisabled,
        user: ctx.user,
      });
      return;
    }

    if (pathname === '/api/auth/setup' && method === 'POST') {
      if (config.authDisabled) {
        throw new HttpError(400, 'Sign-in is disabled in local desktop mode.');
      }
      const ip = getClientIp(req);
      const rl = authLimiter.check(`setup:${ip}`, 10, 15 * 60_000);
      if (!rl.allowed) throw new HttpError(429, `Too many setup attempts. Try again in ${rl.retryAfterSec}s.`);

      if (hasAnyUser(db)) {
        throw new HttpError(403, 'Initial setup has already been completed. Please sign in.');
      }
      const body = await readJsonBody<{ email?: string; displayName?: string; password?: string; timezone?: string }>(req);
      const tz = body.timezone && isValidTimeZone(body.timezone) ? body.timezone : 'America/New_York';
      const user = createUser(db, body.email || '', body.displayName || 'Admin', body.password || '', 'admin');
      seedDefaultWorkspaces(db, tz);
      const session = createSession(db, user.id, req);
      logActivity(db, {
        userId: user.id,
        action: 'auth.setup',
        entityType: 'user',
        entityId: user.id,
        summary: 'Completed initial administrator setup for The Moral Coalition.',
      });
      sendJson(
        res,
        201,
        { user },
        { 'Set-Cookie': buildSessionCookie(session.token, config, 14 * 24 * 3600) }
      );
      return;
    }

    if (pathname === '/api/auth/login' && method === 'POST') {
      if (config.authDisabled) {
        sendJson(res, 200, { user: localOwner });
        return;
      }
      const ip = getClientIp(req);
      const rlIp = authLimiter.check(`login:ip:${ip}`, 20, 15 * 60_000);
      if (!rlIp.allowed) {
        throw new HttpError(429, `Too many login attempts. Wait ${rlIp.retryAfterSec}s.`);
      }
      const body = await readJsonBody<{ email?: string; password?: string }>(req);
      const emailKey = (body.email || '').trim().toLowerCase();
      const rlUser = authLimiter.check(`login:u:${emailKey}`, 10, 15 * 60_000);
      if (!rlUser.allowed) {
        throw new HttpError(429, `Too many login attempts for this account. Wait ${rlUser.retryAfterSec}s.`);
      }
      const user = authenticateUser(db, emailKey, body.password || '');
      if (!user) {
        throw new HttpError(401, 'Invalid email or password.');
      }
      authLimiter.reset(`login:u:${emailKey}`);
      const session = createSession(db, user.id, req);
      sendJson(
        res,
        200,
        { user },
        { 'Set-Cookie': buildSessionCookie(session.token, config, 14 * 24 * 3600) }
      );
      return;
    }

    if (pathname === '/api/auth/logout' && method === 'POST') {
      revokeSession(db, req);
      sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearSessionCookie(config) });
      return;
    }

    if (pathname === '/api/auth/password' && method === 'POST') {
      if (config.authDisabled) {
        throw new HttpError(400, 'Password management is disabled in local desktop mode.');
      }
      const user = requireAuth(ctx);
      const body = await readJsonBody<{ currentPassword?: string; newPassword?: string }>(req);
      try {
        changeUserPassword(db, user.id, body.currentPassword || '', body.newPassword || '');
      } catch (err) {
        throw new HttpError(400, err instanceof Error ? err.message : 'Password update failed.');
      }
      const session = createSession(db, user.id, req);
      sendJson(
        res,
        200,
        { ok: true },
        { 'Set-Cookie': buildSessionCookie(session.token, config, 14 * 24 * 3600) }
      );
      return;
    }

    // 6. Platforms matrix & config status (only auto-publishable platforms exposed; secrets never returned!)
    if (pathname === '/api/platforms' && method === 'GET') {
      requireAuth(ctx);
      const platforms = ALL_PLATFORM_IDS.map((id) => {
        const a = PLATFORM_ADAPTERS[id];
        return {
          ...a.capabilities,
          configured: a.isConfigured(config),
          missingConfigKeys: a.missingConfigKeys(config),
          pinterestEnv: id === 'pinterest' ? config.platforms.pinterestEnv : undefined,
          tiktokAudited: id === 'tiktok' ? config.platforms.tiktokAudited : undefined,
          linkedinOrgEnabled: id === 'linkedin' ? config.platforms.linkedinOrgEnabled : undefined,
        };
      });
      sendJson(res, 200, { platforms, publicBaseUrl: config.publicBaseUrl });
      return;
    }

    // 7. Workspaces
    if (pathname === '/api/workspaces' && method === 'GET') {
      requireAuth(ctx);
      const rows = db.all<Record<string, unknown>>('SELECT * FROM workspaces ORDER BY created_at ASC');
      sendJson(res, 200, {
        workspaces: rows.map((w) => {
          const tz = String(w.timezone || 'America/New_York');
          return {
            id: w.id,
            slug: w.slug,
            name: w.name,
            description: w.description,
            accentColor: w.accent_color,
            timezone: tz,
            createdAt: w.created_at,
          };
        }),
      });
      return;
    }

    if (pathname === '/api/workspaces' && method === 'POST') {
      const user = requireAuth(ctx);
      const body = await readJsonBody<{ name?: string; description?: string; accentColor?: string; timezone?: string }>(req);
      if (!body.name?.trim()) throw new HttpError(400, 'Workspace name is required.');
      const tz = body.timezone && isValidTimeZone(body.timezone) ? body.timezone : 'America/New_York';
      const id = generateId('ws');
      const slugBase = body.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'workspace';
      const slug = `${slugBase}-${id.slice(-4)}`;
      const color = /^#[0-9a-fA-F]{6}$/.test(body.accentColor || '') ? body.accentColor! : '#5e4d8b';
      const now = new Date().toISOString();
      db.run(
        `INSERT INTO workspaces (id, slug, name, description, accent_color, timezone, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        slug,
        body.name.trim().slice(0, 80),
        (body.description || '').slice(0, 300),
        color,
        tz,
        now,
        now
      );
      logActivity(db, { workspaceId: id, userId: user.id, action: 'workspace.created', entityType: 'workspace', entityId: id, summary: `Created workspace "${body.name.trim()}"` });
      sendJson(res, 201, { id });
      return;
    }

    const wsMatch = /^\/api\/workspaces\/([^/]+)$/.exec(pathname);
    if (wsMatch && method === 'PATCH') {
      requireAuth(ctx);
      const ws = requireWorkspace(db, wsMatch[1]);
      const body = await readJsonBody<{ name?: string; description?: string; accentColor?: string; timezone?: string }>(req);
      const tz = body.timezone ? (isValidTimeZone(body.timezone) ? body.timezone : (() => { throw new HttpError(400, 'Invalid IANA timezone.'); })()) : ws.timezone;
      const updates: string[] = ['timezone = ?', 'updated_at = ?'];
      const vals: Array<string | number> = [tz, new Date().toISOString()];
      if (body.name?.trim()) { updates.push('name = ?'); vals.push(body.name.trim().slice(0, 80)); }
      if (body.description !== undefined) { updates.push('description = ?'); vals.push(body.description.slice(0, 300)); }
      if (body.accentColor && /^#[0-9a-fA-F]{6}$/.test(body.accentColor)) { updates.push('accent_color = ?'); vals.push(body.accentColor); }
      vals.push(ws.id);
      db.run(`UPDATE workspaces SET ${updates.join(', ')} WHERE id = ?`, ...vals);
      sendJson(res, 200, { ok: true });
      return;
    }

    // 8. Accounts & Posts routes
    if (await handleAccountsRoutes(ctx)) return;
    if (await handlePostsRoutes(ctx)) return;

    // 9. Media library (with SHA-256 dedup)
    if (pathname === '/api/media' && method === 'GET') {
      requireAuth(ctx);
      const ws = requireWorkspace(db, ctx.url.searchParams.get('workspaceId'));
      const q = (ctx.url.searchParams.get('q') || '').trim().toLowerCase();
      const kind = ctx.url.searchParams.get('kind') || '';
      const conds = ['workspace_id = ?'];
      const params: string[] = [ws.id];
      if (kind && ['image', 'video', 'document'].includes(kind)) {
        conds.push('kind = ?');
        params.push(kind);
      }
      if (q) {
        conds.push('(LOWER(filename_orig) LIKE ? OR LOWER(alt_text) LIKE ? OR LOWER(tags_json) LIKE ?)');
        const like = `%${q}%`;
        params.push(like, like, like);
      }
      const rows = db.all<MediaAssetRecord>(
        `SELECT * FROM media_assets WHERE ${conds.join(' AND ')} ORDER BY created_at DESC LIMIT 500`,
        ...params
      );
      const storage = db.get<{ bytes: number; count: number }>(
        'SELECT COALESCE(SUM(size_bytes), 0) AS bytes, COUNT(*) AS count FROM media_assets WHERE workspace_id = ?',
        ws.id
      );
      sendJson(res, 200, {
        media: rows.map(serializeMediaAsset),
        storage: { totalBytes: storage?.bytes ?? 0, assetCount: storage?.count ?? 0 },
      });
      return;
    }

    if (pathname === '/api/media/upload' && method === 'POST') {
      const user = requireAuth(ctx);
      const ws = requireWorkspace(db, ctx.url.searchParams.get('workspaceId'));
      const results = await handleMultipartUpload(req, db, config, ws.id, user.id);
      sendJson(res, 201, {
        items: results.map((r) => ({ asset: serializeMediaAsset(r.asset), duplicate: r.duplicate })),
      });
      return;
    }

    const mediaFileMatch = /^\/api\/media\/([^/]+)\/file$/.exec(pathname);
    if (mediaFileMatch && (method === 'GET' || method === 'HEAD')) {
      requireAuth(ctx);
      const asset = db.get<MediaAssetRecord>('SELECT * FROM media_assets WHERE id = ?', mediaFileMatch[1]);
      if (!asset) throw new HttpError(404, 'Media asset not found.');
      streamFile(req, res, getMediaFilePath(config, asset), asset.mime_type);
      return;
    }

    const mediaMatch = /^\/api\/media\/([^/]+)$/.exec(pathname);
    if (mediaMatch) {
      requireAuth(ctx);
      const asset = db.get<MediaAssetRecord>('SELECT * FROM media_assets WHERE id = ?', mediaMatch[1]);
      if (!asset) throw new HttpError(404, 'Media asset not found.');
      if (method === 'PATCH') {
        const body = await readJsonBody<{ altText?: string; tags?: string[] }>(req);
        const alt = body.altText !== undefined ? body.altText.slice(0, 1000) : asset.alt_text;
        const tags = Array.isArray(body.tags)
          ? body.tags.map((t) => String(t).trim().slice(0, 40)).filter(Boolean).slice(0, 20)
          : JSON.parse(asset.tags_json || '[]');
        db.run('UPDATE media_assets SET alt_text = ?, tags_json = ? WHERE id = ?', alt, JSON.stringify(tags), asset.id);
        const updated = db.get<MediaAssetRecord>('SELECT * FROM media_assets WHERE id = ?', asset.id)!;
        sendJson(res, 200, { asset: serializeMediaAsset(updated) });
        return;
      }
      if (method === 'DELETE') {
        const inPosts = db.get<{ c: number }>(
          `SELECT COUNT(*) AS c FROM posts WHERE workspace_id = ? AND status IN ('scheduled','publishing') AND media_ids_json LIKE ?`,
          asset.workspace_id,
          `%"${asset.id}"%`
        );
        if (inPosts && inPosts.c > 0) {
          throw new HttpError(409, `Cannot delete: this asset is attached to ${inPosts.c} scheduled post(s). Remove it from those posts first.`);
        }
        const inRec = db.get<{ c: number }>(
          `SELECT COUNT(*) AS c FROM recurrence_rules WHERE workspace_id = ? AND active = 1 AND template_payload_json LIKE ?`,
          asset.workspace_id,
          `%"${asset.id}"%`
        );
        if (inRec && inRec.c > 0) {
          throw new HttpError(409, `Cannot delete: this asset is used by ${inRec.c} active recurring series. Pause or delete the series first.`);
        }
        db.run('DELETE FROM media_assets WHERE id = ?', asset.id);
        safeUnlink(getMediaFilePath(config, asset));
        sendJson(res, 200, { ok: true });
        return;
      }
    }

    // 10. Analytics & Best Time to Post
    if (pathname === '/api/analytics' && method === 'GET') {
      requireAuth(ctx);
      const ws = requireWorkspace(db, ctx.url.searchParams.get('workspaceId'));
      const days = Number.parseInt(ctx.url.searchParams.get('days') || '30', 10) || 30;
      const platform = ctx.url.searchParams.get('platform') || undefined;
      sendJson(res, 200, computeWorkspaceAnalytics(db, ws.id, days, platform));
      return;
    }

    if (pathname === '/api/analytics/sync' && method === 'POST') {
      requireAuth(ctx);
      const body = await readJsonBody<{ workspaceId?: string }>(req);
      const ws = requireWorkspace(db, body.workspaceId);
      const count = await ctx.scheduler.syncAllAnalytics(ws.id);
      sendJson(res, 200, { syncedRecords: count });
      return;
    }

    // 11. Publishing History, Retries, Notifications, Activity Logs
    if (pathname === '/api/activity' && method === 'GET') {
      requireAuth(ctx);
      const wsId = ctx.url.searchParams.get('workspaceId');
      const ws = requireWorkspace(db, wsId);
      const logs = db.all<Record<string, unknown>>(
        `SELECT * FROM activity_logs WHERE workspace_id = ? OR workspace_id IS NULL ORDER BY created_at DESC LIMIT 150`,
        ws.id
      );
      const history = db.all<Record<string, unknown>>(
        `SELECT t.id, t.post_id, t.platform, t.account_type, t.status, t.scheduled_at_utc, t.published_at_utc,
                t.attempts, t.max_attempts, t.next_retry_at_utc, t.remote_post_url,
                t.last_error_code, t.last_error_message, t.last_error_action, t.estimated_cost_millicents,
                p.title AS post_title, p.base_content AS post_preview, a.display_name AS account_name
         FROM post_targets t
         JOIN posts p ON p.id = t.post_id
         LEFT JOIN social_accounts a ON a.id = t.account_id
         WHERE t.workspace_id = ?
         ORDER BY COALESCE(t.published_at_utc, t.updated_at) DESC
         LIMIT 150`,
        ws.id
      );
      const attempts = db.all<Record<string, unknown>>(
        `SELECT pa.* FROM publish_attempts pa
         JOIN post_targets t ON t.id = pa.post_target_id
         WHERE t.workspace_id = ?
         ORDER BY pa.started_at_utc DESC LIMIT 200`,
        ws.id
      );
      sendJson(res, 200, { logs, history, attempts });
      return;
    }

    const retryMatch = /^\/api\/targets\/([^/]+)\/retry$/.exec(pathname);
    if (retryMatch && method === 'POST') {
      const user = requireAuth(ctx);
      const tgt = db.get<{ id: string; post_id: string; workspace_id: string; platform: string; status: string }>(
        'SELECT id, post_id, workspace_id, platform, status FROM post_targets WHERE id = ?',
        retryMatch[1]
      );
      if (!tgt) throw new HttpError(404, 'Publish target not found.');
      if (tgt.status === 'published' || tgt.status === 'publishing' || tgt.status === 'leased') {
        throw new HttpError(409, 'This target is already published or currently publishing.');
      }
      const now = new Date().toISOString();
      db.run(
        `UPDATE post_targets
         SET status='scheduled', scheduled_at_utc=?, next_retry_at_utc=NULL,
             lease_owner=NULL, lease_expires_at_utc=NULL, remote_publish_started_at=NULL,
             attempts=0, updated_at=?
         WHERE id=? AND status NOT IN ('published','publishing','leased')`,
        now,
        now,
        tgt.id
      );
      recomputeParentPostStatus(db, tgt.post_id);
      logActivity(db, {
        workspaceId: tgt.workspace_id,
        userId: user.id,
        action: 'post.retry_queued',
        entityType: 'post_target',
        entityId: tgt.id,
        summary: `Manually queued retry for ${tgt.platform} target.`,
      });
      void ctx.scheduler.tick();
      sendJson(res, 200, { ok: true });
      return;
    }

    if (pathname === '/api/notifications' && method === 'GET') {
      requireAuth(ctx);
      const wsId = ctx.url.searchParams.get('workspaceId');
      const rows = wsId
        ? db.all<Record<string, unknown>>(
            'SELECT * FROM notifications WHERE workspace_id = ? OR workspace_id IS NULL ORDER BY created_at DESC LIMIT 80',
            wsId
          )
        : db.all<Record<string, unknown>>('SELECT * FROM notifications ORDER BY created_at DESC LIMIT 80');
      const unreadCount = rows.filter((r) => !r.read_at).length;
      sendJson(res, 200, { notifications: rows, unreadCount });
      return;
    }

    if (pathname === '/api/notifications/read-all' && method === 'POST') {
      requireAuth(ctx);
      db.run('UPDATE notifications SET read_at = ? WHERE read_at IS NULL', new Date().toISOString());
      sendJson(res, 200, { ok: true });
      return;
    }

    // 12. Overview Dashboard Stats
    if (pathname === '/api/overview' && method === 'GET') {
      requireAuth(ctx);
      const ws = requireWorkspace(db, ctx.url.searchParams.get('workspaceId'));
      const counts = db.get<{
        scheduled: number;
        drafts: number;
        published: number;
        failed: number;
      }>(
        `SELECT
           SUM(CASE WHEN status='scheduled' THEN 1 ELSE 0 END) AS scheduled,
           SUM(CASE WHEN status='draft' THEN 1 ELSE 0 END) AS drafts,
           SUM(CASE WHEN status='published' THEN 1 ELSE 0 END) AS published,
           SUM(CASE WHEN status IN ('failed','partial') THEN 1 ELSE 0 END) AS failed
         FROM posts WHERE workspace_id = ?`,
        ws.id
      );
      const connectedCount = db.get<{ c: number }>('SELECT COUNT(*) AS c FROM social_accounts WHERE workspace_id = ?', ws.id)?.c ?? 0;
      const expiringAccounts = db.all<Record<string, unknown>>(
        `SELECT id, platform, display_name, status, token_expires_at FROM social_accounts
         WHERE workspace_id = ? AND status IN ('expiring','expired','needs_reconnect')`,
        ws.id
      );
      const upcoming = db.all<Record<string, unknown>>(
        `SELECT id, title, base_content, scheduled_at_utc, scheduled_local_iso, scheduled_timezone, status
         FROM posts WHERE workspace_id = ? AND status = 'scheduled'
         ORDER BY scheduled_at_utc ASC LIMIT 8`,
        ws.id
      );
      const mediaStats = db.get<{ count: number; bytes: number }>(
        'SELECT COUNT(*) AS count, COALESCE(SUM(size_bytes), 0) AS bytes FROM media_assets WHERE workspace_id = ?',
        ws.id
      );
      sendJson(res, 200, {
        counts: {
          scheduled: counts?.scheduled ?? 0,
          drafts: counts?.drafts ?? 0,
          published: counts?.published ?? 0,
          failed: counts?.failed ?? 0,
          connectedAccounts: connectedCount,
          mediaCount: mediaStats?.count ?? 0,
          mediaBytes: mediaStats?.bytes ?? 0,
        },
        expiringAccounts,
        upcoming,
      });
      return;
    }

    // 13. Data Export & Hot SQLite Backups
    if (pathname === '/api/backups' && method === 'GET') {
      requireAuth(ctx);
      sendJson(res, 200, { snapshots: listBackupSnapshots(config) });
      return;
    }

    if (pathname === '/api/backups/snapshot' && method === 'POST') {
      const user = requireAuth(ctx);
      const snap = createDatabaseSnapshot(db, config);
      logActivity(db, {
        userId: user.id,
        action: 'backup.created',
        entityType: 'backup',
        summary: `Created SQLite hot backup snapshot ${snap.filename}`,
      });
      sendJson(res, 201, { snapshot: { filename: snap.filename, sizeBytes: snap.sizeBytes } });
      return;
    }

    const dlSnapMatch = /^\/api\/backups\/download\/([^/]+)$/.exec(pathname);
    if (dlSnapMatch && method === 'GET') {
      requireAuth(ctx);
      const filename = path.basename(decodeURIComponent(dlSnapMatch[1]));
      const full = safeResolveInside(config.backupDir, filename);
      streamFile(req, res, full, 'application/octet-stream', filename);
      return;
    }

    if (pathname === '/api/exports/workspace.json' && method === 'GET') {
      requireAuth(ctx);
      const ws = requireWorkspace(db, ctx.url.searchParams.get('workspaceId'));
      const data = exportWorkspaceJson(db, ws.id);
      sendText(res, 200, JSON.stringify(data, null, 2), 'application/json; charset=utf-8', `meridian-${ws.slug}-export.json`);
      return;
    }

    if (pathname === '/api/exports/posts.csv' && method === 'GET') {
      requireAuth(ctx);
      const ws = requireWorkspace(db, ctx.url.searchParams.get('workspaceId'));
      sendText(res, 200, exportPostsCsv(db, ws.id), 'text/csv; charset=utf-8', `meridian-${ws.slug}-posts.csv`);
      return;
    }

    if (pathname === '/api/exports/analytics.csv' && method === 'GET') {
      requireAuth(ctx);
      const ws = requireWorkspace(db, ctx.url.searchParams.get('workspaceId'));
      sendText(res, 200, exportAnalyticsCsv(db, ws.id), 'text/csv; charset=utf-8', `meridian-${ws.slug}-analytics.csv`);
      return;
    }

    throw new HttpError(404, 'API endpoint not found.');
  };

  return http.createServer((req, res) => {
    applySecurityHeaders(res, config.nodeEnv === 'production');
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;
    const method = (req.method || 'GET').toUpperCase();

    if (pathname === '/mcp') {
      void handleMcpRequest(req, res, db, config, scheduler).catch((err) => {
        if (!res.headersSent) {
          sendError(res, 400, err instanceof Error ? err.message : 'MCP request failed.');
        }
      });
      return;
    }

    if (!pathname.startsWith('/api/')) {
      serveStatic(req, res, pathname);
      return;
    }

    const user = localOwner ?? getSessionUser(db, req);
    const ctx: RouteContext = { req, res, url, pathname, method, db, config, scheduler, user };

    void handleApi(ctx).catch((err) => {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (err instanceof HttpError) {
        sendError(res, err.status, err.message);
      } else {
        const msg = err instanceof Error ? err.message : 'Internal server error.';
        console.error('[meridian-api-error]', redactSecrets(msg));
        sendError(res, 400, msg);
      }
    });
  });
}
