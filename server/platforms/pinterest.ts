import type { AppConfig } from '../config.js';
import { classifyHttpFailure, safeFetch } from './http.js';
import {
  composeCaptionWithHashtags,
  PlatformError,
  validateMediaSpecs,
  type AnalyticsItem,
  type DecryptedAccount,
  type OAuthCallbackResult,
  type OAuthStartParams,
  type PlatformAdapter,
  type PublishInput,
  type PublishResult,
  type TokenRefreshResult,
} from './types.js';

const PINTEREST_SCOPES = ['boards:read', 'pins:read', 'pins:write', 'user_accounts:read'];

function apiBase(config: AppConfig): string {
  return config.platforms.pinterestEnv === 'production'
    ? 'https://api.pinterest.com/v5'
    : 'https://api-sandbox.pinterest.com/v5';
}

export async function fetchPinterestBoards(
  config: AppConfig,
  accessToken: string
): Promise<Array<{ id: string; name: string; privacy: string }>> {
  const res = await safeFetch(`${apiBase(config)}/boards?page_size=50`, {
    platformName: 'Pinterest Boards',
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) throw classifyHttpFailure('Pinterest Boards', res);
  const items = ((res.json as Record<string, unknown>)?.items || []) as Array<Record<string, unknown>>;
  return items.map((b) => ({
    id: String(b.id),
    name: String(b.name || b.id),
    privacy: String(b.privacy || 'PUBLIC'),
  }));
}

export const pinterestAdapter: PlatformAdapter = {
  capabilities: {
    id: 'pinterest',
    name: 'Pinterest',
    supportTier: 'approval_required',
    tierLabel: 'Free · Standard Access Review',
    authMode: 'oauth2',
    maxTextLength: 500,
    maxImages: 1,
    maxVideoSizeMb: 2048,
    supportsTextOnly: false,
    supportsImages: true,
    supportsCarousel: false,
    supportsVideo: false,
    supportsLink: true,
    supportsTitle: true,
    supportsAnalytics: true,
    supportsTokenRefresh: true,
    tokenLifespanNote: 'Trial tokens expire in 24h (sandbox); Standard access tokens refresh automatically (~30 days access / 365 days refresh).',
    apiCostNote: '$0 — Free Pinterest API v5.',
    approvalNote: 'Trial access creates sandbox pins visible only to you (PINTEREST_ENV=sandbox). Submit video demo for Standard access to publish public pins.',
    rateLimitNote: '~1,000 requests/day in Trial; higher per-minute bucket in Standard.',
    verificationStatus: 'mock_tested',
  },

  isConfigured: (cfg) => Boolean(cfg.platforms.pinterestAppId && cfg.platforms.pinterestAppSecret),
  missingConfigKeys: (cfg) => [
    ...(!cfg.platforms.pinterestAppId ? ['PINTEREST_APP_ID'] : []),
    ...(!cfg.platforms.pinterestAppSecret ? ['PINTEREST_APP_SECRET'] : []),
  ],

  getAuthorizationUrl(config: AppConfig, params: OAuthStartParams): string {
    const u = new URL('https://www.pinterest.com/oauth/');
    u.searchParams.set('client_id', config.platforms.pinterestAppId);
    u.searchParams.set('redirect_uri', params.redirectUri);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('scope', PINTEREST_SCOPES.join(','));
    u.searchParams.set('state', params.state);
    return u.toString();
  },

  async exchangeOAuthCode(config, { code, redirectUri }): Promise<OAuthCallbackResult> {
    const basicAuth = Buffer.from(`${config.platforms.pinterestAppId}:${config.platforms.pinterestAppSecret}`).toString('base64');
    const tokRes = await safeFetch(`${apiBase(config)}/oauth/token`, {
      method: 'POST',
      platformName: 'Pinterest OAuth',
      headers: {
        Authorization: `Basic ${basicAuth}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
      }).toString(),
    });
    if (!tokRes.ok) throw classifyHttpFailure('Pinterest OAuth', tokRes);
    const tok = tokRes.json as Record<string, unknown>;
    const accessToken = String(tok.access_token || '');

    const meRes = await safeFetch(`${apiBase(config)}/user_account`, {
      platformName: 'Pinterest Profile',
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!meRes.ok) throw classifyHttpFailure('Pinterest Profile', meRes);
    const me = meRes.json as Record<string, unknown>;

    return {
      accounts: [
        {
          accountType: 'business',
          externalId: String(me.username || me.id || 'pinterest'),
          handle: String(me.username || ''),
          displayName: String(me.business_name || me.username || 'Pinterest'),
          avatarUrl: typeof me.profile_image === 'string' ? me.profile_image : undefined,
          accessToken,
          refreshToken: typeof tok.refresh_token === 'string' ? tok.refresh_token : null,
          tokenExpiresAt: new Date(Date.now() + Number(tok.expires_in || 86400) * 1000).toISOString(),
          scopes: String(tok.scope || PINTEREST_SCOPES.join(',')),
          status: config.platforms.pinterestEnv === 'production' ? 'connected' : 'sandbox',
          metadata: { env: config.platforms.pinterestEnv },
        },
      ],
    };
  },

  validateDraft({ title, caption, media, options }) {
    const errors: string[] = [];
    if (!media.length) errors.push('Pinterest requires an image.');
    errors.push(
      ...validateMediaSpecs(media, {
        platformName: 'Pinterest',
        allowedImageMimes: ['image/jpeg', 'image/png'],
        maxImageBytes: 20 * 1024 * 1024,
        maxImages: 1,
        maxVideos: 0,
      })
    );
    if (!options.boardId) errors.push('Select a Pinterest Board ID before scheduling.');
    if (title.length > 100) errors.push('Pinterest pin titles are limited to 100 characters.');
    if (caption.length > 500) errors.push('Pinterest descriptions are limited to 500 characters.');
    return errors;
  },

  async refreshToken(config: AppConfig, account: DecryptedAccount): Promise<TokenRefreshResult> {
    if (!account.refreshToken) {
      throw new PlatformError({
        kind: 'auth_expired',
        code: 'missing_refresh_token',
        message: 'Pinterest refresh token is missing.',
        actionableHint: 'Reconnect Pinterest in Accounts.',
      });
    }
    const basicAuth = Buffer.from(`${config.platforms.pinterestAppId}:${config.platforms.pinterestAppSecret}`).toString('base64');
    const res = await safeFetch(`${apiBase(config)}/oauth/token`, {
      method: 'POST',
      platformName: 'Pinterest Token Refresh',
      headers: {
        Authorization: `Basic ${basicAuth}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: account.refreshToken,
      }).toString(),
    });
    if (!res.ok) throw classifyHttpFailure('Pinterest Token Refresh', res);
    const tok = res.json as Record<string, unknown>;
    return {
      accessToken: String(tok.access_token),
      refreshToken: typeof tok.refresh_token === 'string' ? tok.refresh_token : account.refreshToken,
      expiresAt: new Date(Date.now() + Number(tok.expires_in || 86400) * 1000).toISOString(),
    };
  },

  async publish(config: AppConfig, account: DecryptedAccount, input: PublishInput): Promise<PublishResult> {
    const boardId = String(input.options.boardId || '');
    if (!boardId) {
      throw new PlatformError({
        kind: 'validation',
        code: 'pinterest_board_required',
        message: 'Pinterest requires a destination board ID.',
        actionableHint: 'Select a Pinterest board in the composer before publishing.',
      });
    }
    if (input.media.length === 0) {
      throw new PlatformError({
        kind: 'validation',
        code: 'pinterest_media_required',
        message: 'Pinterest requires an image attachment.',
        actionableHint: 'Attach an image (2:3 vertical recommended) before publishing.',
      });
    }

    const first = input.media[0];
    if (first.kind !== 'image') {
      throw new PlatformError({
        kind: 'validation',
        code: 'pinterest_image_only',
        message: 'Pinterest currently supports image pins only in this build.',
        actionableHint: 'Attach a JPEG, PNG, or WebP image (2:3 vertical recommended).',
      });
    }
    if (!config.publicBaseUrl.startsWith('https://')) {
      throw new PlatformError({
        kind: 'validation',
        code: 'https_required',
        message: 'Pinterest image pins require a publicly reachable HTTPS PUBLIC_BASE_URL.',
        actionableHint: 'Set PUBLIC_BASE_URL=https://social.themoralcoalition.org in .env.',
      });
    }
    const url = input.signedMediaUrls[0];
    const description = composeCaptionWithHashtags(input.caption, input.hashtags).slice(0, 500);
    const body: Record<string, unknown> = {
      board_id: boardId,
      title: (input.title || description.slice(0, 80)).slice(0, 100),
      description,
      alt_text: String(input.options.altText || first.alt_text || '').slice(0, 500) || undefined,
      link: input.link || undefined,
      media_source: { source_type: 'image_url', url },
    };

    input.markFinalPublishStarted();
    const res = await safeFetch(`${apiBase(config)}/pins`, {
      method: 'POST',
      platformName: 'Pinterest Pins',
      headers: {
        Authorization: `Bearer ${account.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw classifyHttpFailure('Pinterest Pins', res);
    const pin = res.json as Record<string, unknown>;
    const id = String(pin.id || '');
    return {
      remotePostId: id,
      remotePostUrl: `https://www.pinterest.com/pin/${id}/`,
      meta: { env: config.platforms.pinterestEnv },
    };
  },

  async fetchAnalytics(config: AppConfig, account: DecryptedAccount): Promise<AnalyticsItem[]> {
    const today = new Date().toISOString().slice(0, 10);
    const start = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
    const res = await safeFetch(
      `${apiBase(config)}/user_account/analytics?start_date=${start}&end_date=${today}`,
      { platformName: 'Pinterest Analytics', headers: { Authorization: `Bearer ${account.accessToken}` } }
    );
    if (!res.ok) return [];
    const summary = (((res.json as Record<string, unknown>)?.all as Record<string, unknown>)?.summary_metrics || {}) as Record<string, unknown>;
    return [
      {
        remotePostId: '__account__',
        metricDate: today,
        publishedAtUtc: null,
        impressions: Number(summary.IMPRESSION || 0),
        reach: 0,
        views: Number(summary.IMPRESSION || 0),
        likes: Number(summary.PIN_CLICK || 0),
        comments: 0,
        shares: 0,
        saves: Number(summary.SAVE || 0),
        clicks: Number(summary.OUTBOUND_CLICK || 0),
        followers: null,
      },
    ];
  },
};
