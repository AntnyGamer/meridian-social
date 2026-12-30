import fs from 'node:fs';
import type { AppConfig } from '../config.js';
import { classifyHttpFailure, safeFetch } from './http.js';
import {
  appendLinkIfMissing,
  composeCaptionWithHashtags,
  PlatformError,
  type AnalyticsItem,
  type DecryptedAccount,
  type OAuthCallbackResult,
  type OAuthStartParams,
  type PlatformAdapter,
  type PublishInput,
  type PublishResult,
  type TokenRefreshResult,
} from './types.js';

const X_SCOPES = ['tweet.read', 'tweet.write', 'users.read', 'media.write', 'offline.access'];
const URL_REGEX = /https?:\/\/[^\s]+/i;

export function estimateXPostCostMillicents(caption: string, link: string, config: AppConfig): number {
  const combined = `${caption} ${link}`.trim();
  const hasUrl = URL_REGEX.test(combined);
  return hasUrl ? config.platforms.xCostUrlMillicents : config.platforms.xCostStandardMillicents;
}

export const xAdapter: PlatformAdapter = {
  capabilities: {
    id: 'x',
    name: 'X / Twitter',
    supportTier: 'paid_credits',
    tierLabel: 'Paid · Pay-Per-Use Credits',
    authMode: 'oauth2',
    maxTextLength: 280,
    maxImages: 4,
    maxVideoSizeMb: 512,
    supportsTextOnly: true,
    supportsImages: true,
    supportsCarousel: true,
    supportsVideo: false,
    supportsLink: true,
    supportsTitle: false,
    supportsAnalytics: true,
    supportsTokenRefresh: true,
    tokenLifespanNote: 'OAuth 2.0 PKCE with offline.access refresh tokens (auto-refreshed).',
    apiCostNote: 'NO FREE TIER. Prepaid credits: ~$0.015/post (text/media) and ~$0.200/post WITH a URL! Workspace spend cap defaults to $0.00.',
    approvalNote: 'Requires funded developer credits in console.x.com. Free tier was discontinued for general developers.',
    rateLimitNote: 'Dynamic per-account/app window; billed per API call.',
    verificationStatus: 'mock_tested',
  },

  isConfigured: (cfg) => Boolean(cfg.platforms.xClientId && cfg.platforms.xClientSecret),
  missingConfigKeys: (cfg) => [
    ...(!cfg.platforms.xClientId ? ['X_CLIENT_ID'] : []),
    ...(!cfg.platforms.xClientSecret ? ['X_CLIENT_SECRET'] : []),
  ],

  estimateCostMillicents({ caption, link, config }) {
    return estimateXPostCostMillicents(caption, link, config);
  },

  getAuthorizationUrl(config: AppConfig, params: OAuthStartParams): string {
    const u = new URL('https://x.com/i/oauth2/authorize');
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('client_id', config.platforms.xClientId);
    u.searchParams.set('redirect_uri', params.redirectUri);
    u.searchParams.set('scope', X_SCOPES.join(' '));
    u.searchParams.set('state', params.state);
    u.searchParams.set('code_challenge', params.codeChallenge);
    u.searchParams.set('code_challenge_method', 'S256');
    return u.toString();
  },

  async exchangeOAuthCode(config, { code, redirectUri, codeVerifier }): Promise<OAuthCallbackResult> {
    const basicAuth = Buffer.from(`${config.platforms.xClientId}:${config.platforms.xClientSecret}`).toString('base64');
    const tokRes = await safeFetch('https://api.x.com/2/oauth2/token', {
      method: 'POST',
      platformName: 'X OAuth',
      headers: {
        Authorization: `Basic ${basicAuth}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        code,
        grant_type: 'authorization_code',
        redirect_uri: redirectUri,
        code_verifier: codeVerifier || '',
      }).toString(),
    });
    if (!tokRes.ok) throw classifyHttpFailure('X OAuth', tokRes);
    const tok = tokRes.json as Record<string, unknown>;
    const accessToken = String(tok.access_token || '');

    const meRes = await safeFetch('https://api.x.com/2/users/me?user.fields=profile_image_url,username,name', {
      platformName: 'X Profile',
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!meRes.ok) throw classifyHttpFailure('X Profile', meRes);
    const data = ((meRes.json as Record<string, unknown>)?.data || {}) as Record<string, unknown>;

    return {
      accounts: [
        {
          accountType: 'profile',
          externalId: String(data.id),
          handle: String(data.username || data.id),
          displayName: String(data.name || `@${data.username || data.id}`),
          avatarUrl: typeof data.profile_image_url === 'string' ? data.profile_image_url : undefined,
          accessToken,
          refreshToken: typeof tok.refresh_token === 'string' ? tok.refresh_token : null,
          tokenExpiresAt: new Date(Date.now() + Number(tok.expires_in || 7200) * 1000).toISOString(),
          scopes: String(tok.scope || X_SCOPES.join(' ')),
        },
      ],
    };
  },

  validateDraft({ caption, link, media }) {
    const errors: string[] = [];
    const text = appendLinkIfMissing(caption, link);
    if (!text.trim() && media.length === 0) errors.push('X post requires text or media.');
    // X counts every URL as 23 chars via t.co
    const normalized = text.replace(/https?:\/\/[^\s]+/g, 'x'.repeat(23));
    if (normalized.length > 280) {
      errors.push(`X post exceeds 280 characters (approx. ${normalized.length} with t.co link weighting).`);
    }
    if (media.filter((m) => m.kind === 'image').length > 4) {
      errors.push('X allows up to 4 images per post.');
    }
    if (media.some((m) => m.kind === 'video')) {
      errors.push('X video upload requires chunked v2 init/append/finalize (not yet implemented in this build); attach up to 4 images or text.');
    }
    return errors;
  },

  async refreshToken(config: AppConfig, account: DecryptedAccount): Promise<TokenRefreshResult> {
    if (!account.refreshToken) {
      throw new PlatformError({
        kind: 'auth_expired',
        code: 'missing_refresh_token',
        message: 'X refresh token is missing.',
        actionableHint: 'Reconnect your X account in Accounts.',
      });
    }
    const basicAuth = Buffer.from(`${config.platforms.xClientId}:${config.platforms.xClientSecret}`).toString('base64');
    const res = await safeFetch('https://api.x.com/2/oauth2/token', {
      method: 'POST',
      platformName: 'X Token Refresh',
      headers: {
        Authorization: `Basic ${basicAuth}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: account.refreshToken,
      }).toString(),
    });
    if (!res.ok) throw classifyHttpFailure('X Token Refresh', res);
    const tok = res.json as Record<string, unknown>;
    return {
      accessToken: String(tok.access_token),
      refreshToken: typeof tok.refresh_token === 'string' ? tok.refresh_token : account.refreshToken,
      expiresAt: new Date(Date.now() + Number(tok.expires_in || 7200) * 1000).toISOString(),
    };
  },

  async publish(_config: AppConfig, account: DecryptedAccount, input: PublishInput): Promise<PublishResult> {
    const text = appendLinkIfMissing(composeCaptionWithHashtags(input.caption, input.hashtags), input.link);
    const mediaIds: string[] = [];

    for (let i = 0; i < input.media.length; i++) {
      const m = input.media[i];
      const fileBuf = fs.readFileSync(input.mediaFilePaths[i]);
      const form = new FormData();
      form.append('media', new Blob([fileBuf], { type: m.mime_type }), m.filename_orig);
      form.append('media_category', m.kind === 'video' ? 'tweet_video' : m.mime_type === 'image/gif' ? 'tweet_gif' : 'tweet_image');
      const upRes = await safeFetch('https://api.x.com/2/media/upload', {
        method: 'POST',
        platformName: 'X Media Upload',
        headers: { Authorization: `Bearer ${account.accessToken}` },
        body: form,
        timeoutMs: 90_000,
      });
      if (!upRes.ok) throw classifyHttpFailure('X Media Upload', upRes, 'Ensure X Developer Console has credits funded and media.write scope granted.');
      const upData = ((upRes.json as Record<string, unknown>)?.data || upRes.json) as Record<string, unknown>;
      const mid = String(upData.id || upData.media_id_string || '');
      if (mid) mediaIds.push(mid);
    }

    const body: Record<string, unknown> = { text };
    if (mediaIds.length > 0) {
      body.media = { media_ids: mediaIds };
    }

    input.markFinalPublishStarted();
    const res = await safeFetch('https://api.x.com/2/tweets', {
      method: 'POST',
      platformName: 'X API',
      headers: {
        Authorization: `Bearer ${account.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      if (res.status === 402) {
        throw new PlatformError({
          kind: 'paid_required',
          code: 'x_credits_depleted',
          httpStatus: 402,
          message: 'X Developer API credit balance is empty or spending limit reached.',
          actionableHint: 'Top up credits in console.x.com or switch this post to free platforms (Bluesky, Threads, etc.).',
        });
      }
      throw classifyHttpFailure('X API', res, 'Check X Developer Console credits, spend cap, and account permissions.');
    }
    const data = ((res.json as Record<string, unknown>)?.data || {}) as Record<string, unknown>;
    const id = String(data.id || '');
    return {
      remotePostId: id,
      remotePostUrl: `https://x.com/${encodeURIComponent(account.handle)}/status/${id}`,
    };
  },

  async fetchAnalytics(_config: AppConfig, account: DecryptedAccount): Promise<AnalyticsItem[]> {
    // Note: owned reads cost $0.001/resource on X pay-per-use! Keep capped at 10 recent posts to minimize credit burn.
    const today = new Date().toISOString().slice(0, 10);
    const items: AnalyticsItem[] = [];
    const res = await safeFetch(
      `https://api.x.com/2/users/${encodeURIComponent(account.externalId)}/tweets?max_results=10&tweet.fields=created_at,public_metrics`,
      { platformName: 'X Analytics', headers: { Authorization: `Bearer ${account.accessToken}` } }
    );
    if (!res.ok) throw classifyHttpFailure('X Analytics', res);
    const data = ((res.json as Record<string, unknown>)?.data || []) as Array<Record<string, unknown>>;
    for (const tw of data) {
      const pm = (tw.public_metrics || {}) as Record<string, unknown>;
      items.push({
        remotePostId: String(tw.id),
        metricDate: today,
        publishedAtUtc: typeof tw.created_at === 'string' ? tw.created_at : null,
        impressions: Number(pm.impression_count || 0),
        reach: 0,
        views: Number(pm.impression_count || 0),
        likes: Number(pm.like_count || 0),
        comments: Number(pm.reply_count || 0),
        shares: Number(pm.retweet_count || 0) + Number(pm.quote_count || 0),
        saves: Number(pm.bookmark_count || 0),
        clicks: 0,
        followers: null,
      });
    }
    return items;
  },
};
