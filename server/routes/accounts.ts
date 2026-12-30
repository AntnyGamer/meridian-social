import type { RouteContext } from '../httpUtil.js';
import { HttpError, readJsonBody, redirect, requireAuth, requireWorkspace, sendJson } from '../httpUtil.js';
import { decryptSecret, encryptSecret, generateId, generatePkce, randomToken, sha256Hex } from '../crypto.js';
import { logActivity } from '../notify.js';
import { createBlueskySession } from '../platforms/bluesky.js';
import { fetchRedditFlairs, fetchRedditSubreddits } from '../platforms/reddit.js';
import { fetchPinterestBoards } from '../platforms/pinterest.js';
import { queryTikTokCreatorInfo } from '../platforms/tiktok.js';
import { getAdapter } from '../platforms/registry.js';
import { decryptAccountRow } from '../scheduler.js';
import type { PlatformId } from '../platforms/types.js';
import { redactSecrets } from '../security.js';

interface DbAccount {
  id: string;
  workspace_id: string;
  platform: PlatformId;
  account_type: string;
  external_id: string;
  handle: string;
  display_name: string;
  avatar_url: string | null;
  access_token_enc: string | null;
  refresh_token_enc: string | null;
  token_expires_at: string | null;
  token_last_refreshed_at: string | null;
  scopes: string;
  metadata_json: string;
  status: string;
  last_error: string | null;
  last_synced_at: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * NEVER expose access/refresh tokens in API responses!
 */
export function serializeAccount(a: DbAccount): Record<string, unknown> {
  const daysLeft = a.token_expires_at
    ? Math.floor((Date.parse(a.token_expires_at) - Date.now()) / 86_400_000)
    : null;
  return {
    id: a.id,
    workspaceId: a.workspace_id,
    platform: a.platform,
    accountType: a.account_type,
    externalId: a.external_id,
    handle: a.handle,
    displayName: a.display_name,
    avatarUrl: a.avatar_url,
    tokenExpiresAt: a.token_expires_at,
    tokenDaysLeft: daysLeft,
    tokenLastRefreshedAt: a.token_last_refreshed_at,
    hasRefreshToken: Boolean(a.refresh_token_enc),
    scopes: a.scopes,
    metadata: JSON.parse(a.metadata_json || '{}'),
    status: a.status,
    lastError: a.last_error,
    lastSyncedAt: a.last_synced_at,
    createdAt: a.created_at,
  };
}

function upsertConnectedAccount(
  ctx: RouteContext,
  params: {
    workspaceId: string;
    platform: PlatformId;
    accountType: string;
    externalId: string;
    handle: string;
    displayName: string;
    avatarUrl?: string;
    accessToken: string;
    refreshToken?: string | null;
    tokenExpiresAt?: string | null;
    scopes?: string;
    status?: string;
    metadata?: Record<string, unknown>;
  }
): DbAccount {
  const now = new Date().toISOString();
  const existing = ctx.db.get<{ id: string }>(
    'SELECT id FROM social_accounts WHERE workspace_id = ? AND platform = ? AND account_type = ? AND external_id = ?',
    params.workspaceId,
    params.platform,
    params.accountType,
    params.externalId
  );
  const id = existing?.id ?? generateId('acc');
  const aad = `${id}:${params.platform}`;
  const accessEnc = encryptSecret(params.accessToken, ctx.config.encryptionKey, ctx.config.encryptionKeyId, aad);
  const refreshEnc = params.refreshToken
    ? encryptSecret(params.refreshToken, ctx.config.encryptionKey, ctx.config.encryptionKeyId, aad)
    : null;

  if (existing) {
    ctx.db.run(
      `UPDATE social_accounts
       SET handle=?, display_name=?, avatar_url=?, access_token_enc=?, refresh_token_enc=COALESCE(?, refresh_token_enc),
           token_expires_at=?, token_last_refreshed_at=?, scopes=?, metadata_json=?, status=?, last_error=NULL, updated_at=?
       WHERE id=?`,
      params.handle,
      params.displayName,
      params.avatarUrl ?? null,
      accessEnc,
      refreshEnc,
      params.tokenExpiresAt ?? null,
      now,
      params.scopes ?? '',
      JSON.stringify(params.metadata ?? {}),
      params.status ?? 'connected',
      now,
      id
    );
  } else {
    ctx.db.run(
      `INSERT INTO social_accounts
       (id, workspace_id, platform, account_type, external_id, handle, display_name, avatar_url, access_token_enc, refresh_token_enc, token_expires_at, token_last_refreshed_at, scopes, metadata_json, status, last_error, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
      id,
      params.workspaceId,
      params.platform,
      params.accountType,
      params.externalId,
      params.handle,
      params.displayName,
      params.avatarUrl ?? null,
      accessEnc,
      refreshEnc,
      params.tokenExpiresAt ?? null,
      now,
      params.scopes ?? '',
      JSON.stringify(params.metadata ?? {}),
      params.status ?? 'connected',
      now,
      now
    );
  }

  return ctx.db.get<DbAccount>('SELECT * FROM social_accounts WHERE id = ?', id)!;
}

export async function handleOAuthCallback(ctx: RouteContext, platformParam: string): Promise<void> {
  const errorParam = ctx.url.searchParams.get('error');
  const errorDesc = ctx.url.searchParams.get('error_description');
  if (errorParam) {
    redirect(ctx.res, `/#/accounts?oauthError=${encodeURIComponent(redactSecrets(errorDesc || errorParam))}`);
    return;
  }

  const code = ctx.url.searchParams.get('code') || '';
  const state = ctx.url.searchParams.get('state') || '';
  if (!code || !state) {
    redirect(ctx.res, `/#/accounts?oauthError=${encodeURIComponent('Missing OAuth code or state parameter.')}`);
    return;
  }

  const stateHash = sha256Hex(state);
  // Single-use state consumption prevents replay & login-CSRF attacks!
  const stored = ctx.db.get<{
    workspace_id: string;
    user_id: string;
    platform: string;
    account_type: string;
    code_verifier_enc: string | null;
    redirect_uri: string;
    expires_at: string;
  }>('DELETE FROM oauth_states WHERE state_hash = ? RETURNING *', stateHash);

  if (!stored || stored.platform !== platformParam || Date.parse(stored.expires_at) < Date.now()) {
    redirect(ctx.res, `/#/accounts?oauthError=${encodeURIComponent('OAuth session expired or invalid state. Please try connecting again.')}`);
    return;
  }

  const adapter = getAdapter(platformParam);
  if (!adapter?.exchangeOAuthCode) {
    redirect(ctx.res, `/#/accounts?oauthError=${encodeURIComponent('Platform does not support OAuth callback.')}`);
    return;
  }

  try {
    const codeVerifier = stored.code_verifier_enc
      ? decryptSecret(stored.code_verifier_enc, ctx.config.encryptionKey, `oauth:${stateHash}`)
      : null;
    const result = await adapter.exchangeOAuthCode(ctx.config, {
      code,
      redirectUri: stored.redirect_uri,
      codeVerifier,
      accountType: stored.account_type,
    });

    for (const acc of result.accounts) {
      upsertConnectedAccount(ctx, {
        workspaceId: stored.workspace_id,
        platform: platformParam as PlatformId,
        ...acc,
      });
    }

    logActivity(ctx.db, {
      workspaceId: stored.workspace_id,
      userId: stored.user_id,
      action: 'account.connected',
      entityType: 'social_account',
      summary: `Connected ${result.accounts.length} ${adapter.capabilities.name} account(s) via OAuth.`,
    });

    redirect(
      ctx.res,
      `/#/accounts?oauthSuccess=${encodeURIComponent(`Connected ${result.accounts.map((a) => a.displayName).join(', ')}`)}`
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'OAuth token exchange failed.';
    redirect(ctx.res, `/#/accounts?oauthError=${encodeURIComponent(redactSecrets(msg).slice(0, 300))}`);
  }
}

export async function handleAccountsRoutes(ctx: RouteContext): Promise<boolean> {
  const { pathname, method, db, config, res } = ctx;

  // GET /api/accounts?workspaceId=...
  if (pathname === '/api/accounts' && method === 'GET') {
    requireAuth(ctx);
    const wsId = ctx.url.searchParams.get('workspaceId');
    const rows = wsId
      ? db.all<DbAccount>('SELECT * FROM social_accounts WHERE workspace_id = ? ORDER BY platform, display_name', wsId)
      : db.all<DbAccount>('SELECT * FROM social_accounts ORDER BY workspace_id, platform, display_name');
    sendJson(res, 200, { accounts: rows.map(serializeAccount) });
    return true;
  }

  // POST /api/accounts/bluesky/connect (App Password auth — zero developer app needed!)
  if (pathname === '/api/accounts/bluesky/connect' && method === 'POST') {
    const user = requireAuth(ctx);
    const body = await readJsonBody<{
      workspaceId?: string;
      identifier?: string;
      appPassword?: string;
      pdsUrl?: string;
    }>(ctx.req);
    const ws = requireWorkspace(db, body.workspaceId);
    if (!body.identifier?.trim() || !body.appPassword?.trim()) {
      throw new HttpError(400, 'Bluesky handle/email and App Password are required.');
    }
    const pds = (body.pdsUrl || config.platforms.blueskyPdsDefault).trim();
    const session = await createBlueskySession(pds, body.identifier, body.appPassword);

    const saved = upsertConnectedAccount(ctx, {
      workspaceId: ws.id,
      platform: 'bluesky',
      accountType: 'profile',
      externalId: session.did,
      handle: session.handle,
      displayName: session.displayName,
      avatarUrl: session.avatarUrl,
      accessToken: session.accessJwt,
      refreshToken: session.refreshJwt,
      tokenExpiresAt: new Date(Date.now() + 90 * 60_000).toISOString(),
      scopes: 'atproto:app_password',
      status: 'connected',
      metadata: { pdsUrl: session.pdsUrl },
    });

    logActivity(db, {
      workspaceId: ws.id,
      userId: user.id,
      action: 'account.connected',
      entityType: 'social_account',
      entityId: saved.id,
      summary: `Connected Bluesky account @${session.handle}`,
    });

    sendJson(res, 201, { account: serializeAccount(saved) });
    return true;
  }

  // POST /api/accounts/oauth/start
  if (pathname === '/api/accounts/oauth/start' && method === 'POST') {
    const user = requireAuth(ctx);
    const body = await readJsonBody<{ workspaceId?: string; platform?: string; accountType?: string }>(ctx.req);
    const ws = requireWorkspace(db, body.workspaceId);
    const platform = body.platform || '';
    const adapter = getAdapter(platform);
    if (!adapter || !adapter.getAuthorizationUrl) {
      throw new HttpError(400, `Platform "${platform}" does not support OAuth authorization.`);
    }
    if (!adapter.isConfigured(config)) {
      throw new HttpError(
        400,
        `${adapter.capabilities.name} is missing server credentials: ${adapter.missingConfigKeys(config).join(', ')}. See docs/API_SETUP_GUIDE.md.`
      );
    }
    const accountType = body.accountType || 'default';
    if (platform === 'linkedin' && accountType === 'organization' && !config.platforms.linkedinOrgEnabled) {
      throw new HttpError(
        400,
        'LinkedIn Organization pages require Community Management API approval. Set LINKEDIN_ORG_ENABLED=true in .env after approval.'
      );
    }

    const state = randomToken(32);
    const stateHash = sha256Hex(state);
    const pkce = generatePkce();
    const redirectUri = `${config.publicBaseUrl}/api/oauth/callback/${platform}`;
    const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();

    db.run('DELETE FROM oauth_states WHERE expires_at <= ?', new Date().toISOString());
    db.run(
      `INSERT INTO oauth_states (state_hash, workspace_id, user_id, platform, account_type, code_verifier_enc, redirect_uri, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      stateHash,
      ws.id,
      user.id,
      platform,
      accountType,
      encryptSecret(pkce.verifier, config.encryptionKey, config.encryptionKeyId, `oauth:${stateHash}`),
      redirectUri,
      expiresAt,
      new Date().toISOString()
    );

    const authUrl = adapter.getAuthorizationUrl(config, {
      state,
      redirectUri,
      codeChallenge: pkce.challenge,
      accountType,
    });
    sendJson(res, 200, { authorizationUrl: authUrl, redirectUri });
    return true;
  }

  // Account-specific routes: /api/accounts/:id[/subaction]
  const m = /^\/api\/accounts\/([^/]+)(?:\/([a-z-]+))?$/.exec(pathname);
  if (!m) return false;
  const [, accountId, sub] = m;
  const user = requireAuth(ctx);

  const row = db.get<DbAccount>('SELECT * FROM social_accounts WHERE id = ?', accountId);
  if (!row) throw new HttpError(404, 'Account not found.');

  if (!sub && method === 'DELETE') {
    db.run('DELETE FROM social_accounts WHERE id = ?', row.id);
    logActivity(db, {
      workspaceId: row.workspace_id,
      userId: user.id,
      action: 'account.disconnected',
      entityType: 'social_account',
      entityId: row.id,
      summary: `Disconnected ${row.platform} account ${row.display_name}`,
    });
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (sub === 'refresh' && method === 'POST') {
    const adapter = getAdapter(row.platform);
    if (!adapter?.refreshToken) {
      throw new HttpError(400, 'This platform does not support programmatic token refresh. Reconnect manually.');
    }
    const dec = decryptAccountRow(row, config);
    const refreshed = await adapter.refreshToken(config, dec);
    const aad = `${row.id}:${row.platform}`;
    const now = new Date().toISOString();
    db.run(
      `UPDATE social_accounts
       SET access_token_enc=?, refresh_token_enc=?, token_expires_at=?, token_last_refreshed_at=?, status='connected', last_error=NULL, updated_at=?
       WHERE id=?`,
      encryptSecret(refreshed.accessToken, config.encryptionKey, config.encryptionKeyId, aad),
      refreshed.refreshToken ? encryptSecret(refreshed.refreshToken, config.encryptionKey, config.encryptionKeyId, aad) : row.refresh_token_enc,
      refreshed.expiresAt,
      now,
      now,
      row.id
    );
    const updated = db.get<DbAccount>('SELECT * FROM social_accounts WHERE id = ?', row.id)!;
    sendJson(res, 200, { account: serializeAccount(updated) });
    return true;
  }

  if (sub === 'reddit-subreddits' && method === 'GET') {
    if (row.platform !== 'reddit') throw new HttpError(400, 'Not a Reddit account.');
    const dec = decryptAccountRow(row, config);
    const subreddits = await fetchRedditSubreddits(config, dec.accessToken);
    sendJson(res, 200, { subreddits });
    return true;
  }

  if (sub === 'reddit-flairs' && method === 'GET') {
    if (row.platform !== 'reddit') throw new HttpError(400, 'Not a Reddit account.');
    const subreddit = ctx.url.searchParams.get('subreddit') || '';
    const dec = decryptAccountRow(row, config);
    const data = await fetchRedditFlairs(config, dec.accessToken, subreddit);
    sendJson(res, 200, data);
    return true;
  }

  if (sub === 'pinterest-boards' && method === 'GET') {
    if (row.platform !== 'pinterest') throw new HttpError(400, 'Not a Pinterest account.');
    const dec = decryptAccountRow(row, config);
    const boards = await fetchPinterestBoards(config, dec.accessToken);
    sendJson(res, 200, { boards });
    return true;
  }

  if (sub === 'tiktok-creator-info' && method === 'GET') {
    if (row.platform !== 'tiktok') throw new HttpError(400, 'Not a TikTok account.');
    const dec = decryptAccountRow(row, config);
    const info = await queryTikTokCreatorInfo(dec.accessToken);
    sendJson(res, 200, { creatorInfo: info });
    return true;
  }

  return false;
}
