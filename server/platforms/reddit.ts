import fs from 'node:fs';
import type { AppConfig } from '../config.js';
import { classifyHttpFailure, safeFetch } from './http.js';
import {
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

const REDDIT_SCOPES = ['identity', 'submit', 'flair', 'read', 'mysubreddits', 'history'];

export interface RedditFlair {
  id: string;
  text: string;
  textEditable: boolean;
}

export interface RedditPostRequirements {
  isFlairRequired: boolean;
  titleTextMinLength: number | null;
  titleTextMaxLength: number | null;
  bodyRestrictionPolicy: string | null;
  allowedPostTypes: string[];
}

export async function fetchRedditSubreddits(
  config: AppConfig,
  accessToken: string
): Promise<Array<{ name: string; title: string; subscribers: number; allowImages: boolean; allowVideos: boolean }>> {
  const res = await safeFetch('https://oauth.reddit.com/subreddits/mine/subscriber?limit=100', {
    platformName: 'Reddit Subreddits',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'User-Agent': config.platforms.redditUserAgent,
    },
  });
  if (!res.ok) throw classifyHttpFailure('Reddit Subreddits', res);
  const children = (((res.json as Record<string, unknown>)?.data as Record<string, unknown>)?.children || []) as Array<{
    data: Record<string, unknown>;
  }>;
  return children.map((c) => ({
    name: String(c.data.display_name || ''),
    title: String(c.data.title || c.data.display_name || ''),
    subscribers: Number(c.data.subscribers || 0),
    allowImages: Boolean(c.data.allow_images ?? true),
    allowVideos: Boolean(c.data.allow_videos ?? true),
  }));
}

export async function fetchRedditFlairs(
  config: AppConfig,
  accessToken: string,
  subreddit: string
): Promise<{ flairs: RedditFlair[]; requirements: RedditPostRequirements }> {
  const sub = subreddit.replace(/^r\//i, '').trim();
  if (!/^[A-Za-z0-9_]{2,25}$/.test(sub)) {
    throw new PlatformError({
      kind: 'validation',
      code: 'invalid_subreddit',
      message: `Invalid subreddit name: "${subreddit}".`,
      actionableHint: 'Enter a valid subreddit name (letters, numbers, underscores, 2-25 chars).',
    });
  }

  let flairs: RedditFlair[] = [];
  const flairRes = await safeFetch(`https://oauth.reddit.com/r/${encodeURIComponent(sub)}/api/link_flair_v2`, {
    platformName: 'Reddit Flairs',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'User-Agent': config.platforms.redditUserAgent,
    },
  });
  if (flairRes.ok && Array.isArray(flairRes.json)) {
    flairs = (flairRes.json as Array<Record<string, unknown>>).map((f) => ({
      id: String(f.id || ''),
      text: String(f.text || ''),
      textEditable: Boolean(f.text_editable),
    }));
  }

  const reqRes = await safeFetch(`https://oauth.reddit.com/api/v1/${encodeURIComponent(sub)}/post_requirements`, {
    platformName: 'Reddit Post Requirements',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'User-Agent': config.platforms.redditUserAgent,
    },
  });
  let requirements: RedditPostRequirements = {
    isFlairRequired: false,
    titleTextMinLength: null,
    titleTextMaxLength: 300,
    bodyRestrictionPolicy: null,
    allowedPostTypes: ['self', 'link', 'image', 'video'],
  };
  if (reqRes.ok && reqRes.json && typeof reqRes.json === 'object') {
    const r = reqRes.json as Record<string, unknown>;
    requirements = {
      isFlairRequired: Boolean(r.is_flair_required),
      titleTextMinLength: typeof r.title_text_min_length === 'number' ? r.title_text_min_length : null,
      titleTextMaxLength: typeof r.title_text_max_length === 'number' ? r.title_text_max_length : 300,
      bodyRestrictionPolicy: typeof r.body_restriction_policy === 'string' ? r.body_restriction_policy : null,
      allowedPostTypes: Array.isArray(r.allowed_post_types) ? r.allowed_post_types.map(String) : ['self', 'link', 'image', 'video'],
    };
  }

  return { flairs, requirements };
}

/**
 * Generates an Assisted Manual Post Handoff payload so users WITHOUT grandfathered
 * Reddit Data API keys (closed Oct 31, 2026) can still draft/schedule Reddit posts on
 * the calendar and publish cleanly in seconds without scraping or violating Reddit ToS.
 */
export function buildRedditManualHandoff(input: {
  subreddit?: string;
  title?: string;
  caption?: string;
  link?: string;
  flairText?: string;
  postType?: string;
}): { submitUrl: string; title: string; body: string; subreddit: string; flairText: string } {
  const sub = (input.subreddit || '').replace(/^r\//i, '').trim();
  const baseUrl = sub ? `https://www.reddit.com/r/${encodeURIComponent(sub)}/submit` : 'https://www.reddit.com/submit';
  const u = new URL(baseUrl);
  const postType = input.postType || (input.link ? 'link' : 'self');
  if (input.title) u.searchParams.set('title', input.title.slice(0, 300));
  if (postType === 'link' && input.link) {
    u.searchParams.set('url', input.link);
  } else if (input.caption) {
    u.searchParams.set('text', input.caption);
  }
  return {
    submitUrl: u.toString(),
    title: input.title || '',
    body: input.caption || '',
    subreddit: sub,
    flairText: input.flairText || '',
  };
}

export const redditAdapter: PlatformAdapter = {
  capabilities: {
    id: 'reddit',
    name: 'Reddit',
    supportTier: 'policy_closed',
    tierLabel: 'Closed · Legacy/Enterprise Keys Only',
    authMode: 'oauth2',
    maxTextLength: 40000,
    maxImages: 20,
    maxVideoSizeMb: 1024,
    supportsTextOnly: true,
    supportsImages: true,
    supportsCarousel: true,
    supportsVideo: true,
    supportsLink: true,
    supportsTitle: true,
    supportsAnalytics: true,
    supportsTokenRefresh: true,
    tokenLifespanNote: 'OAuth 2.0 permanent duration refresh token (for grandfathered/approved apps only).',
    apiCostNote: 'New public Data API requests CLOSED Oct 31, 2026. Commercial access requires enterprise contract.',
    approvalNote: 'Full official OAuth2 adapter (subreddits, flairs, text/link/image/video) is implemented & mock-tested, but unusable without legacy/approved credentials. Built-in Assisted Manual Handoff keeps Reddit on your calendar with zero ToS violations.',
    rateLimitNote: '100 queries/min (legacy non-commercial free tier).',
    verificationStatus: 'mock_tested',
  },

  isConfigured: (cfg) => Boolean(cfg.platforms.redditClientId && cfg.platforms.redditClientSecret),
  missingConfigKeys: (cfg) => [
    ...(!cfg.platforms.redditClientId ? ['REDDIT_CLIENT_ID'] : []),
    ...(!cfg.platforms.redditClientSecret ? ['REDDIT_CLIENT_SECRET'] : []),
  ],

  getAuthorizationUrl(config: AppConfig, params: OAuthStartParams): string {
    const u = new URL('https://www.reddit.com/api/v1/authorize');
    u.searchParams.set('client_id', config.platforms.redditClientId);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('state', params.state);
    u.searchParams.set('redirect_uri', params.redirectUri);
    u.searchParams.set('duration', 'permanent');
    u.searchParams.set('scope', REDDIT_SCOPES.join(' '));
    return u.toString();
  },

  async exchangeOAuthCode(config, { code, redirectUri }): Promise<OAuthCallbackResult> {
    const basicAuth = Buffer.from(`${config.platforms.redditClientId}:${config.platforms.redditClientSecret}`).toString('base64');
    const tokRes = await safeFetch('https://www.reddit.com/api/v1/access_token', {
      method: 'POST',
      platformName: 'Reddit OAuth',
      headers: {
        Authorization: `Basic ${basicAuth}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': config.platforms.redditUserAgent,
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
      }).toString(),
    });
    if (!tokRes.ok) throw classifyHttpFailure('Reddit OAuth', tokRes);
    const tok = tokRes.json as Record<string, unknown>;
    const accessToken = String(tok.access_token || '');

    const meRes = await safeFetch('https://oauth.reddit.com/api/v1/me', {
      platformName: 'Reddit Profile',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'User-Agent': config.platforms.redditUserAgent,
      },
    });
    if (!meRes.ok) throw classifyHttpFailure('Reddit Profile', meRes);
    const me = meRes.json as Record<string, unknown>;
    const username = String(me.name || '');

    return {
      accounts: [
        {
          accountType: 'profile',
          externalId: String(me.id || username),
          handle: `u/${username}`,
          displayName: `u/${username}`,
          avatarUrl: typeof me.icon_img === 'string' ? me.icon_img.split('?')[0] : undefined,
          accessToken,
          refreshToken: typeof tok.refresh_token === 'string' ? tok.refresh_token : null,
          tokenExpiresAt: new Date(Date.now() + Number(tok.expires_in || 3600) * 1000).toISOString(),
          scopes: String(tok.scope || REDDIT_SCOPES.join(' ')),
        },
      ],
    };
  },

  validateDraft({ title, link, media, options }) {
    const errors: string[] = [];
    const sub = String(options.subreddit || '').replace(/^r\//i, '').trim();
    if (!sub || !/^[A-Za-z0-9_]{2,25}$/.test(sub)) {
      errors.push('Reddit requires a valid target subreddit (e.g. MoralPhilosophy).');
    }
    if (!title.trim()) errors.push('Reddit requires a post title.');
    if (title.trim().length > 300) errors.push('Reddit titles are limited to 300 characters.');
    const kind = String(options.postType || 'self');
    if (kind === 'link' && !link.trim()) {
      errors.push('Reddit link posts require a URL.');
    }
    if ((kind === 'image' || kind === 'video') && media.length === 0) {
      errors.push(`Reddit ${kind} posts require an attached ${kind} file.`);
    }
    return errors;
  },

  async refreshToken(config: AppConfig, account: DecryptedAccount): Promise<TokenRefreshResult> {
    if (!account.refreshToken) {
      throw new PlatformError({
        kind: 'auth_expired',
        code: 'missing_refresh_token',
        message: 'Reddit refresh token is missing.',
        actionableHint: 'Reconnect Reddit if you hold approved/legacy API credentials.',
      });
    }
    const basicAuth = Buffer.from(`${config.platforms.redditClientId}:${config.platforms.redditClientSecret}`).toString('base64');
    const res = await safeFetch('https://www.reddit.com/api/v1/access_token', {
      method: 'POST',
      platformName: 'Reddit Token Refresh',
      headers: {
        Authorization: `Basic ${basicAuth}`,
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': config.platforms.redditUserAgent,
      },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: account.refreshToken,
      }).toString(),
    });
    if (!res.ok) throw classifyHttpFailure('Reddit Token Refresh', res);
    const tok = res.json as Record<string, unknown>;
    return {
      accessToken: String(tok.access_token),
      refreshToken: typeof tok.refresh_token === 'string' ? tok.refresh_token : account.refreshToken,
      expiresAt: new Date(Date.now() + Number(tok.expires_in || 3600) * 1000).toISOString(),
    };
  },

  async publish(config: AppConfig, account: DecryptedAccount, input: PublishInput): Promise<PublishResult> {
    const subreddit = String(input.options.subreddit || '').replace(/^r\//i, '').trim();
    const postType = String(input.options.postType || (input.media.some((m) => m.kind === 'video') ? 'video' : input.media.some((m) => m.kind === 'image') ? 'image' : input.link ? 'link' : 'self'));
    const headers = {
      Authorization: `Bearer ${account.accessToken}`,
      'User-Agent': config.platforms.redditUserAgent,
    };

    const form = new URLSearchParams({
      sr: subreddit,
      title: input.title.trim().slice(0, 300),
      api_type: 'json',
      resubmit: 'false',
      sendreplies: 'true',
      nsfw: input.options.nsfw ? 'true' : 'false',
      spoiler: input.options.spoiler ? 'true' : 'false',
    });

    if (typeof input.options.flairId === 'string' && input.options.flairId) {
      form.set('flair_id', input.options.flairId);
    }
    if (typeof input.options.flairText === 'string' && input.options.flairText) {
      form.set('flair_text', input.options.flairText.slice(0, 64));
    }

    // Upload media asset via Reddit's official lease endpoint when posting image/video
    if ((postType === 'image' || postType === 'video') && input.media.length > 0) {
      const idx = input.media.findIndex((m) => m.kind === (postType === 'video' ? 'video' : 'image'));
      if (idx === -1) {
        throw new PlatformError({
          kind: 'validation',
          code: 'reddit_media_mismatch',
          message: `No matching ${postType} asset attached for Reddit post.`,
          actionableHint: `Attach a ${postType} file or switch Reddit post type.`,
        });
      }
      const asset = input.media[idx];
      const fileBuf = fs.readFileSync(input.mediaFilePaths[idx]);

      const leaseRes = await safeFetch('https://oauth.reddit.com/api/media/asset.json', {
        method: 'POST',
        platformName: 'Reddit Media Lease',
        headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          filepath: asset.filename_orig,
          mimetype: asset.mime_type,
        }).toString(),
      });
      if (!leaseRes.ok) throw classifyHttpFailure('Reddit Media Lease', leaseRes);
      const leaseJson = leaseRes.json as Record<string, unknown>;
      const args = (leaseJson.args || {}) as Record<string, unknown>;
      const actionUrl = String(args.action || '');
      const uploadUrl = actionUrl.startsWith('//') ? `https:${actionUrl}` : actionUrl;
      const fields = (args.fields || []) as Array<{ name: string; value: string }>;

      const s3Form = new FormData();
      for (const f of fields) s3Form.append(f.name, f.value);
      s3Form.append('file', new Blob([fileBuf], { type: asset.mime_type }), asset.filename_orig);

      const s3Res = await safeFetch(uploadUrl, {
        method: 'POST',
        platformName: 'Reddit Media Upload',
        body: s3Form,
        timeoutMs: 120_000,
      });
      if (!s3Res.ok) throw classifyHttpFailure('Reddit Media Upload', s3Res);

      const assetId = String(((leaseJson.asset as Record<string, unknown>)?.asset_id) || '');
      const mediaUrl = postType === 'video'
        ? `https://reddit-uploaded-video.s3-accelerate.amazonaws.com/${assetId}`
        : `https://reddit-uploaded-media.s3-accelerate.amazonaws.com/${assetId}`;

      form.set('kind', postType === 'video' ? 'video' : 'image');
      form.set('url', mediaUrl);
      if (input.caption.trim()) form.set('text', input.caption.trim());
    } else if (postType === 'link') {
      form.set('kind', 'link');
      form.set('url', input.link.trim());
    } else {
      form.set('kind', 'self');
      form.set('text', input.caption.trim());
    }

    input.markFinalPublishStarted();
    const res = await safeFetch('https://oauth.reddit.com/api/submit', {
      method: 'POST',
      platformName: 'Reddit Submit',
      headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    if (!res.ok) {
      throw classifyHttpFailure(
        'Reddit',
        res,
        'New Reddit public Data API keys closed Oct 31, 2026. If your credentials are revoked, use the Assisted Manual Handoff button.'
      );
    }

    const jsonWrap = (res.json as Record<string, unknown>)?.json as Record<string, unknown> | undefined;
    const errors = (jsonWrap?.errors || []) as Array<string[]>;
    if (errors.length > 0) {
      const [code, msg] = errors[0];
      throw new PlatformError({
        kind: code === 'RATELIMIT' ? 'rate_limited' : 'validation',
        code: String(code || 'reddit_submit_error'),
        message: `Reddit rejected submission: ${msg || code}`,
        retryAfterSec: code === 'RATELIMIT' ? 300 : undefined,
        actionableHint:
          code === 'SUBMIT_VALIDATION_FLAIR_REQUIRED'
            ? 'This subreddit requires a post flair. Select a flair in the composer and retry.'
            : 'Check subreddit rules, flair, title length, and karma/posting limits.',
      });
    }

    const data = (jsonWrap?.data || {}) as Record<string, unknown>;
    return {
      remotePostId: String(data.name || data.id || ''),
      remotePostUrl: String(data.url || `https://www.reddit.com/r/${encodeURIComponent(subreddit)}/`),
    };
  },

  async fetchAnalytics(config: AppConfig, account: DecryptedAccount): Promise<AnalyticsItem[]> {
    const today = new Date().toISOString().slice(0, 10);
    const username = account.handle.replace(/^u\//i, '');
    const res = await safeFetch(
      `https://oauth.reddit.com/user/${encodeURIComponent(username)}/submitted?limit=25`,
      {
        platformName: 'Reddit Analytics',
        headers: {
          Authorization: `Bearer ${account.accessToken}`,
          'User-Agent': config.platforms.redditUserAgent,
        },
      }
    );
    if (!res.ok) throw classifyHttpFailure('Reddit Analytics', res);
    const children = (((res.json as Record<string, unknown>)?.data as Record<string, unknown>)?.children || []) as Array<{
      data: Record<string, unknown>;
    }>;
    return children.map((c) => ({
      remotePostId: String(c.data.name || c.data.id),
      metricDate: today,
      publishedAtUtc: typeof c.data.created_utc === 'number' ? new Date(c.data.created_utc * 1000).toISOString() : null,
      impressions: 0,
      reach: 0,
      views: 0,
      likes: Number(c.data.score || 0),
      comments: Number(c.data.num_comments || 0),
      shares: Number(c.data.num_crossposts || 0),
      saves: 0,
      clicks: 0,
      followers: null,
    }));
  },
};
