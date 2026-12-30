import type http from 'node:http';
import type { AppConfig } from './config.js';
import type { Db } from './db.js';
import { generateId, sha256Hex, timingSafeStringEqual } from './crypto.js';
import { computeWorkspaceAnalytics } from './analytics.js';
import { logActivity } from './notify.js';
import { ALL_PLATFORM_IDS, getAdapter, PLATFORM_ADAPTERS } from './platforms/registry.js';
import { composeCaptionWithHashtags } from './platforms/types.js';
import type { MediaAssetRecord } from './media.js';
import { formatLocalIso, isValidTimeZone, localIsoToUtc, utcToLocalParts } from './timezone.js';
import { recomputeParentPostStatus, type Scheduler } from './scheduler.js';
import { readJsonBody, sendJson } from './httpUtil.js';
import { getClientIp, RateLimiter } from './security.js';

const mcpAuthLimiter = new RateLimiter();

interface JsonRpcReq {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

const DEFAULT_WS_ID = 'ws_moral_coalition';

const MCP_TOOLS = [
  {
    name: 'list_channels',
    description:
      'List all connected social media accounts and supported free platforms (Bluesky, YouTube, Facebook Pages, Instagram, Threads, LinkedIn, TikTok, Pinterest). Use this before creating posts to see available accounts and requirements.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'list_posts',
    description: 'List scheduled, draft, published, or failed posts in TMC Social.',
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['all', 'draft', 'scheduled', 'publishing', 'published', 'partial', 'failed'],
          description: 'Filter posts by status (default: all).',
        },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Max posts to return (default: 25).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'list_media',
    description:
      'List uploaded media library assets (ID, filename, MIME type, dimensions, size). Use this to inspect media IDs and verify format compatibility before attaching them to posts.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['all', 'image', 'video', 'document'] },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_analytics',
    description: 'Get engagement totals, per-platform stats, top posts, and recommended posting times.',
    inputSchema: {
      type: 'object',
      properties: {
        days: { type: 'integer', minimum: 7, maximum: 365, description: 'Lookback window in days (default: 30).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'validate_post',
    description:
      'Pre-flight validate a post against every selected platform (media format, file size, aspect ratio, character limits, TikTok privacy/disclosure, Pinterest board) without saving or publishing anything.',
    inputSchema: {
      type: 'object',
      required: ['platforms'],
      properties: {
        title: { type: 'string' },
        caption: { type: 'string' },
        link: { type: 'string' },
        hashtags: { type: 'array', items: { type: 'string' } },
        mediaIds: { type: 'array', items: { type: 'string' } },
        platforms: { type: 'array', items: { type: 'string', enum: ALL_PLATFORM_IDS } },
        platformOptions: {
          type: 'object',
          description: 'Optional map of platformId -> options (e.g. { tiktok: { privacyLevel: "SELF_ONLY", confirmedDisclosure: true }, pinterest: { boardId: "..." } }).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'create_post',
    description:
      'Create a post in TMC Social as a draft (default), scheduled post, or immediate publish. Strictly rejects invalid posts (wrong image format like PNG on TikTok or WebP on Instagram, oversized files, missing required media/options) before saving.',
    inputSchema: {
      type: 'object',
      required: ['platforms'],
      properties: {
        mode: { type: 'string', enum: ['draft', 'schedule', 'publish_now'], description: 'Default: draft.' },
        title: { type: 'string' },
        caption: { type: 'string' },
        link: { type: 'string' },
        hashtags: { type: 'array', items: { type: 'string' } },
        mediaIds: { type: 'array', items: { type: 'string' } },
        platforms: { type: 'array', items: { type: 'string', enum: ALL_PLATFORM_IDS }, minItems: 1 },
        scheduledLocalIso: { type: 'string', description: 'Local wall-clock time YYYY-MM-DDTHH:MM (required when mode="schedule").' },
        timezone: { type: 'string', description: 'IANA timezone (defaults to workspace timezone).' },
        platformOptions: {
          type: 'object',
          description: 'Optional map of platformId -> options object (TikTok privacyLevel/confirmedDisclosure, YouTube isShort/privacyStatus, Pinterest boardId, etc.).',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'reschedule_post',
    description: 'Reschedule an existing draft or scheduled post to a new DST-safe local time.',
    inputSchema: {
      type: 'object',
      required: ['postId', 'scheduledLocalIso'],
      properties: {
        postId: { type: 'string' },
        scheduledLocalIso: { type: 'string', description: 'YYYY-MM-DDTHH:MM' },
        timezone: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'delete_post',
    description: 'Delete a post by ID from TMC Social (does not remove already-published posts from external platforms).',
    inputSchema: {
      type: 'object',
      required: ['postId'],
      properties: { postId: { type: 'string' } },
      additionalProperties: false,
    },
  },
];

function isAuthorizedMcp(req: http.IncomingMessage, config: AppConfig): { ok: boolean; status: number; error?: string } {
  if (!config.mcpApiKey || config.mcpApiKey.length < 24) {
    return {
      ok: false,
      status: 503,
      error: 'MCP server disabled. Set MCP_API_KEY (24+ characters) in .env to connect ChatGPT.',
    };
  }
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token) {
    return { ok: false, status: 401, error: 'Missing Authorization: Bearer <MCP_API_KEY> header.' };
  }
  if (!timingSafeStringEqual(sha256Hex(token), sha256Hex(config.mcpApiKey))) {
    return { ok: false, status: 403, error: 'Invalid MCP API key.' };
  }
  return { ok: true, status: 200 };
}

function getWorkspaceOrThrow(db: Db): { id: string; timezone: string } {
  const ws = db.get<{ id: string; timezone: string }>('SELECT id, timezone FROM workspaces WHERE id = ?', DEFAULT_WS_ID)
    ?? db.get<{ id: string; timezone: string }>('SELECT id, timezone FROM workspaces ORDER BY created_at ASC LIMIT 1');
  if (!ws) throw new Error('Workspace not initialized yet.');
  return ws;
}

function validateArgsForPlatforms(
  db: Db,
  config: AppConfig,
  workspaceId: string,
  args: Record<string, unknown>
): { valid: boolean; errors: string[]; media: MediaAssetRecord[]; platforms: string[] } {
  const platforms = Array.isArray(args.platforms) ? args.platforms.map((p) => String(p).trim().toLowerCase()) : [];
  const title = String(args.title || '');
  const caption = String(args.caption || '');
  const link = String(args.link || '');
  const hashtags = Array.isArray(args.hashtags)
    ? args.hashtags.map((h) => String(h).trim()).filter(Boolean).slice(0, 50)
    : [];
  const mediaIds = Array.isArray(args.mediaIds) ? args.mediaIds.map(String) : [];
  const platformOptions = (args.platformOptions && typeof args.platformOptions === 'object' ? args.platformOptions : {}) as Record<string, Record<string, unknown>>;

  const errors: string[] = [];
  if (platforms.length === 0) errors.push('Select at least one platform.');

  const media: MediaAssetRecord[] = [];
  for (const mid of mediaIds) {
    const asset = db.get<MediaAssetRecord>('SELECT * FROM media_assets WHERE id = ? AND workspace_id = ?', mid, workspaceId);
    if (!asset) errors.push(`Media asset not found: ${mid}`);
    else media.push(asset);
  }

  const captionWithTags = composeCaptionWithHashtags(caption, hashtags);
  for (const pid of platforms) {
    const adapter = getAdapter(pid);
    if (!adapter) {
      errors.push(`Unsupported platform: ${pid}`);
      continue;
    }
    const opts = platformOptions[pid] && typeof platformOptions[pid] === 'object' ? platformOptions[pid] : {};
    if (adapter.validateDraft) {
      const pErrs = adapter.validateDraft({ title, caption: captionWithTags, link, media, options: opts, config });
      for (const e of pErrs) errors.push(`${adapter.capabilities.name}: ${e}`);
    }
  }
  return { valid: errors.length === 0, errors, media, platforms };
}

async function runTool(
  name: string,
  args: Record<string, unknown>,
  db: Db,
  config: AppConfig,
  scheduler: Scheduler
): Promise<{ isError?: boolean; data: unknown }> {
  const ws = getWorkspaceOrThrow(db);

  if (name === 'list_channels') {
    const accounts = db.all<Record<string, unknown>>(
      'SELECT id, platform, account_type, handle, display_name, status, token_expires_at FROM social_accounts WHERE workspace_id = ? ORDER BY platform',
      ws.id
    );
    const platforms = ALL_PLATFORM_IDS.map((id) => {
      const c = PLATFORM_ADAPTERS[id].capabilities;
      return {
        id: c.id,
        name: c.name,
        configured: PLATFORM_ADAPTERS[id].isConfigured(config),
        maxTextLength: c.maxTextLength,
        maxImages: c.maxImages,
        supportsVideo: c.supportsVideo,
        supportsTextOnly: c.supportsTextOnly,
        supportsTitle: c.supportsTitle,
      };
    });
    return { data: { workspaceId: ws.id, timezone: ws.timezone, connectedAccounts: accounts, platforms } };
  }

  if (name === 'list_posts') {
    const status = typeof args.status === 'string' && args.status !== 'all' ? args.status : null;
    const limit = Math.max(1, Math.min(100, Number(args.limit) || 25));
    const rows = status
      ? db.all<Record<string, unknown>>(
          'SELECT id, title, base_content, base_link, status, scheduled_local_iso, scheduled_timezone, scheduled_at_utc FROM posts WHERE workspace_id = ? AND status = ? ORDER BY COALESCE(scheduled_at_utc, updated_at) DESC LIMIT ?',
          ws.id,
          status,
          limit
        )
      : db.all<Record<string, unknown>>(
          'SELECT id, title, base_content, base_link, status, scheduled_local_iso, scheduled_timezone, scheduled_at_utc FROM posts WHERE workspace_id = ? ORDER BY COALESCE(scheduled_at_utc, updated_at) DESC LIMIT ?',
          ws.id,
          limit
        );
    const posts = rows.map((p) => ({
      ...p,
      platforms: db
        .all<{ platform: string; status: string; remote_post_url: string | null }>('SELECT platform, status, remote_post_url FROM post_targets WHERE post_id = ?', String(p.id)),
    }));
    return { data: { posts } };
  }

  if (name === 'list_media') {
    const kind = typeof args.kind === 'string' && ['image', 'video', 'document'].includes(args.kind) ? args.kind : null;
    const limit = Math.max(1, Math.min(100, Number(args.limit) || 30));
    const rows = kind
      ? db.all<Record<string, unknown>>(
          'SELECT id, filename_orig, mime_type, kind, size_bytes, width, height, alt_text, created_at FROM media_assets WHERE workspace_id = ? AND kind = ? ORDER BY created_at DESC LIMIT ?',
          ws.id,
          kind,
          limit
        )
      : db.all<Record<string, unknown>>(
          'SELECT id, filename_orig, mime_type, kind, size_bytes, width, height, alt_text, created_at FROM media_assets WHERE workspace_id = ? ORDER BY created_at DESC LIMIT ?',
          ws.id,
          limit
        );
    return { data: { media: rows } };
  }

  if (name === 'get_analytics') {
    const days = Math.max(7, Math.min(365, Number(args.days) || 30));
    return { data: computeWorkspaceAnalytics(db, ws.id, days) };
  }

  if (name === 'validate_post') {
    const res = validateArgsForPlatforms(db, config, ws.id, args);
    return { data: { valid: res.valid, errors: res.errors } };
  }

  if (name === 'create_post') {
    const mode = args.mode === 'schedule' || args.mode === 'publish_now' ? args.mode : 'draft';
    const check = validateArgsForPlatforms(db, config, ws.id, args);
    if (mode !== 'draft' && !check.valid) {
      return { isError: true, data: { error: 'Post failed pre-flight validation.', details: check.errors } };
    }
    if (check.platforms.length === 0) {
      return { isError: true, data: { error: 'At least one platform is required.' } };
    }
    const tz = typeof args.timezone === 'string' && isValidTimeZone(args.timezone) ? args.timezone : ws.timezone;
    let scheduledUtc: string | null = null;
    let scheduledLocalIso: string | null = null;
    let dstNote: string | undefined;

    if (mode === 'publish_now') {
      const now = new Date();
      scheduledUtc = now.toISOString();
      scheduledLocalIso = formatLocalIso(utcToLocalParts(now, tz));
    } else if (args.scheduledLocalIso) {
      const conv = localIsoToUtc(String(args.scheduledLocalIso), tz);
      scheduledUtc = conv.utcDate.toISOString();
      scheduledLocalIso = String(args.scheduledLocalIso).slice(0, 16);
      dstNote = conv.dstNote;
    } else if (mode === 'schedule') {
      return { isError: true, data: { error: 'scheduledLocalIso (YYYY-MM-DDTHH:MM) is required when mode="schedule".' } };
    }

    const title = String(args.title || '').slice(0, 300);
    const caption = String(args.caption || '');
    const link = String(args.link || '').slice(0, 2000);
    const hashtags = Array.isArray(args.hashtags)
      ? args.hashtags.map((h) => String(h).trim()).filter(Boolean).slice(0, 50)
      : [];
    const mediaIds = Array.isArray(args.mediaIds) ? args.mediaIds.map(String) : [];
    const unconnectedPlatforms = check.platforms.filter(
      (pid) => !db.get('SELECT id FROM social_accounts WHERE workspace_id = ? AND platform = ? LIMIT 1', ws.id, pid)
    );
    if (mode === 'publish_now' && unconnectedPlatforms.length > 0) {
      return {
        isError: true,
        data: {
          error: `Connect account(s) first before publish_now: ${unconnectedPlatforms.join(', ')}.`,
          unconnectedPlatforms,
        },
      };
    }
    const platformOptions = (args.platformOptions && typeof args.platformOptions === 'object' ? args.platformOptions : {}) as Record<string, Record<string, unknown>>;
    const postId = generateId('pst');
    const nowIso = new Date().toISOString();

    db.transaction(() => {
      db.run(
        `INSERT INTO posts (id, workspace_id, title, base_content, base_link, hashtags_json, media_ids_json, status, scheduled_at_utc, scheduled_timezone, scheduled_local_iso, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        postId,
        ws.id,
        title,
        caption,
        link,
        JSON.stringify(hashtags),
        JSON.stringify(mediaIds),
        mode === 'draft' ? 'draft' : 'scheduled',
        scheduledUtc,
        tz,
        scheduledLocalIso,
        nowIso,
        nowIso
      );

      check.platforms.forEach((pid, idx) => {
        const acc = db.get<{ id: string; account_type: string }>(
          'SELECT id, account_type FROM social_accounts WHERE workspace_id = ? AND platform = ? ORDER BY created_at ASC LIMIT 1',
          ws.id,
          pid
        );
        const opts = platformOptions[pid] && typeof platformOptions[pid] === 'object' ? platformOptions[pid] : {};
        db.run(
          `INSERT INTO post_targets (id, post_id, workspace_id, account_id, platform, account_type, platform_options_json, idempotency_key, status, scheduled_at_utc, max_attempts, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          generateId('tgt'),
          postId,
          ws.id,
          acc?.id ?? null,
          pid,
          acc?.account_type ?? 'default',
          JSON.stringify(opts),
          `${postId}:${pid}:mcp:${idx}`,
          mode === 'draft' ? 'draft' : 'scheduled',
          scheduledUtc,
          config.maxRetryAttempts,
          nowIso,
          nowIso
        );
      });
      recomputeParentPostStatus(db, postId);
    });

    logActivity(db, {
      workspaceId: ws.id,
      action: 'post.created_via_mcp',
      entityType: 'post',
      entityId: postId,
      summary: `ChatGPT/MCP created ${mode} post for ${check.platforms.join(', ')}.`,
    });

    if (mode === 'publish_now') void scheduler.tick();
    return {
      data: {
        postId,
        status: mode === 'draft' ? 'draft' : 'scheduled',
        scheduledLocalIso,
        timezone: tz,
        dstNote,
        warnings: mode === 'draft' ? check.errors : [],
        unconnectedPlatforms,
      },
    };
  }

  if (name === 'reschedule_post') {
    const postId = String(args.postId || '');
    const existing = db.get<{ id: string; workspace_id: string; scheduled_timezone: string }>(
      'SELECT id, workspace_id, scheduled_timezone FROM posts WHERE id = ?',
      postId
    );
    if (!existing) return { isError: true, data: { error: 'Post not found.' } };
    const editable = db.get<{ c: number }>(
      `SELECT COUNT(*) AS c FROM post_targets WHERE post_id = ? AND status IN ('draft','scheduled')`,
      postId
    )?.c ?? 0;
    if (editable === 0) {
      return { isError: true, data: { error: 'Cannot reschedule a published, active, or failed post.' } };
    }
    const tz = typeof args.timezone === 'string' && isValidTimeZone(args.timezone) ? args.timezone : existing.scheduled_timezone;
    const conv = localIsoToUtc(String(args.scheduledLocalIso || ''), tz);
    const nowIso = new Date().toISOString();
    db.transaction(() => {
      db.run(
        'UPDATE posts SET scheduled_at_utc = ?, scheduled_timezone = ?, scheduled_local_iso = ?, updated_at = ? WHERE id = ?',
        conv.utcDate.toISOString(),
        tz,
        String(args.scheduledLocalIso).slice(0, 16),
        nowIso,
        postId
      );
      db.run(
        `UPDATE post_targets SET scheduled_at_utc = ?, next_retry_at_utc = NULL, status = CASE WHEN status='draft' THEN 'scheduled' ELSE status END, updated_at = ? WHERE post_id = ? AND status IN ('draft','scheduled')`,
        conv.utcDate.toISOString(),
        nowIso,
        postId
      );
      recomputeParentPostStatus(db, postId);
    });
    return { data: { ok: true, postId, scheduledLocalIso: String(args.scheduledLocalIso).slice(0, 16), timezone: tz, dstNote: conv.dstNote } };
  }

  if (name === 'delete_post') {
    const postId = String(args.postId || '');
    const r = db.run('DELETE FROM posts WHERE id = ?', postId);
    if (Number(r.changes) === 0) return { isError: true, data: { error: 'Post not found.' } };
    return { data: { ok: true, deletedPostId: postId } };
  }

  return { isError: true, data: { error: `Unknown tool: ${name}` } };
}

export async function handleMcpRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  db: Db,
  config: AppConfig,
  scheduler: Scheduler
): Promise<void> {
  const auth = isAuthorizedMcp(req, config);
  if (!auth.ok) {
    if (auth.status === 401 || auth.status === 403) {
      const rl = mcpAuthLimiter.check(`mcp:${getClientIp(req)}`, 20, 15 * 60_000);
      if (!rl.allowed) {
        sendJson(res, 429, { error: `Too many failed MCP auth attempts. Retry in ${rl.retryAfterSec}s.` });
        return;
      }
    }
    sendJson(res, auth.status, { error: auth.error });
    return;
  }

  const method = (req.method || 'GET').toUpperCase();
  if (method !== 'POST') {
    res.writeHead(405, { Allow: 'POST', 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Use HTTP POST for Streamable HTTP MCP JSON-RPC requests.' }));
    return;
  }

  const rawBody = await readJsonBody<unknown>(req, 1024 * 1024);
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid JSON-RPC request object.' } });
    return;
  }
  const rpc = rawBody as JsonRpcReq;
  const id = rpc.id ?? null;

  if (rpc.method === 'notifications/initialized') {
    res.writeHead(202);
    res.end();
    return;
  }

  if (rpc.method === 'initialize') {
    const clientProto = typeof rpc.params?.protocolVersion === 'string' ? rpc.params.protocolVersion : '2025-03-26';
    const protocolVersion = clientProto === '2024-11-05' ? '2024-11-05' : '2025-03-26';
    sendJson(res, 200, {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'tmc-social', version: '1.0.0' },
      },
    });
    return;
  }

  if (rpc.method === 'ping') {
    sendJson(res, 200, { jsonrpc: '2.0', id, result: {} });
    return;
  }

  if (rpc.method === 'tools/list') {
    sendJson(res, 200, { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } });
    return;
  }

  if (rpc.method === 'tools/call') {
    const toolName = String(rpc.params?.name || '');
    const toolArgs = (rpc.params?.arguments && typeof rpc.params.arguments === 'object'
      ? rpc.params.arguments
      : {}) as Record<string, unknown>;
    try {
      const outcome = await runTool(toolName, toolArgs, db, config, scheduler);
      sendJson(res, 200, {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(outcome.data, null, 2) }],
          isError: Boolean(outcome.isError),
        },
      });
    } catch (err) {
      sendJson(res, 200, {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify({ error: err instanceof Error ? err.message : 'Tool error' }) }],
          isError: true,
        },
      });
    }
    return;
  }

  sendJson(res, 200, {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${String(rpc.method || '')}` },
  });
}
