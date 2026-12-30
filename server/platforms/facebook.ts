import type { AppConfig } from '../config.js';
import { classifyHttpFailure, safeFetch } from './http.js';
import {
  composeCaptionWithHashtags,
  PlatformError,
  type AnalyticsItem,
  type DecryptedAccount,
  type OAuthCallbackResult,
  type OAuthStartParams,
  type PlatformAdapter,
  type PublishInput,
  type PublishResult,
} from './types.js';

const FB_SCOPES = [
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_posts',
  'read_insights',
  'business_management',
];

export const facebookAdapter: PlatformAdapter = {
  capabilities: {
    id: 'facebook',
    name: 'Facebook Pages',
    supportTier: 'dev_mode_free',
    tierLabel: 'Free · Dev Mode for Own Pages',
    authMode: 'oauth2',
    maxTextLength: 63206,
    maxImages: 10,
    maxVideoSizeMb: 1024,
    supportsTextOnly: true,
    supportsImages: true,
    supportsCarousel: true,
    supportsVideo: true,
    supportsLink: true,
    supportsTitle: false,
    supportsAnalytics: true,
    supportsTokenRefresh: false,
    tokenLifespanNote: 'Page token exchanged from long-lived user token does not expire unless password/app access changes.',
    apiCostNote: '$0 — Free Meta Graph API.',
    approvalNote: 'Works immediately in Development Mode for Facebook Pages you admin.',
    rateLimitNote: 'Dynamic Meta app/page call quota (~200 calls/hr/user).',
    verificationStatus: 'mock_tested',
  },

  isConfigured: (cfg) => Boolean(cfg.platforms.metaAppId && cfg.platforms.metaAppSecret),
  missingConfigKeys: (cfg) => [
    ...(!cfg.platforms.metaAppId ? ['META_APP_ID'] : []),
    ...(!cfg.platforms.metaAppSecret ? ['META_APP_SECRET'] : []),
  ],

  getAuthorizationUrl(config: AppConfig, params: OAuthStartParams): string {
    const v = config.platforms.metaGraphVersion;
    const u = new URL(`https://www.facebook.com/${v}/dialog/oauth`);
    u.searchParams.set('client_id', config.platforms.metaAppId);
    u.searchParams.set('redirect_uri', params.redirectUri);
    u.searchParams.set('scope', FB_SCOPES.join(','));
    u.searchParams.set('state', params.state);
    u.searchParams.set('response_type', 'code');
    return u.toString();
  },

  async exchangeOAuthCode(config, { code, redirectUri }): Promise<OAuthCallbackResult> {
    const v = config.platforms.metaGraphVersion;
    const shortRes = await safeFetch(
      `https://graph.facebook.com/${v}/oauth/access_token?` +
        new URLSearchParams({
          client_id: config.platforms.metaAppId,
          client_secret: config.platforms.metaAppSecret,
          redirect_uri: redirectUri,
          code,
        }).toString(),
      { platformName: 'Facebook OAuth' }
    );
    if (!shortRes.ok) throw classifyHttpFailure('Facebook OAuth', shortRes);
    const shortToken = String((shortRes.json as Record<string, unknown>).access_token || '');

    // Upgrade to 60-day long-lived user token FIRST so derived Page tokens never expire!
    const longRes = await safeFetch(
      `https://graph.facebook.com/${v}/oauth/access_token?` +
        new URLSearchParams({
          grant_type: 'fb_exchange_token',
          client_id: config.platforms.metaAppId,
          client_secret: config.platforms.metaAppSecret,
          fb_exchange_token: shortToken,
        }).toString(),
      { platformName: 'Facebook Token Exchange' }
    );
    if (!longRes.ok) throw classifyHttpFailure('Facebook Token Exchange', longRes);
    const longUserToken = String((longRes.json as Record<string, unknown>).access_token || '');

    const pagesRes = await safeFetch(
      `https://graph.facebook.com/${v}/me/accounts?` +
        new URLSearchParams({
          fields: 'id,name,username,access_token,picture{url},fan_count',
          limit: '100',
          access_token: longUserToken,
        }).toString(),
      { platformName: 'Facebook Pages' }
    );
    if (!pagesRes.ok) throw classifyHttpFailure('Facebook Pages', pagesRes);
    const pages = ((pagesRes.json as Record<string, unknown>)?.data || []) as Array<Record<string, unknown>>;
    if (pages.length === 0) {
      throw new PlatformError({
        kind: 'validation',
        code: 'no_facebook_pages',
        message: 'No Facebook Pages were returned for this account.',
        actionableHint: 'Ensure you are an Admin of the Facebook Page and selected it in the Meta consent dialog.',
      });
    }

    return {
      accounts: pages.map((p) => {
        const pic = ((p.picture as Record<string, unknown>)?.data as Record<string, unknown>)?.url;
        return {
          accountType: 'page',
          externalId: String(p.id),
          handle: String(p.username || p.id),
          displayName: String(p.name || 'Facebook Page'),
          avatarUrl: typeof pic === 'string' ? pic : undefined,
          accessToken: String(p.access_token),
          refreshToken: null,
          tokenExpiresAt: null, // Never-expiring Page access token
          scopes: FB_SCOPES.join(','),
          metadata: { pageFollowers: p.fan_count ?? null, tokenType: 'non_expiring_page' },
        };
      }),
    };
  },

  validateDraft({ caption, link, media }) {
    const errors: string[] = [];
    if (!caption.trim() && !link.trim() && media.length === 0) {
      errors.push('Facebook Pages require text, a link, or media.');
    }
    if (caption.length > 63206) {
      errors.push('Facebook post exceeds the 63,206 character limit.');
    }
    if (media.some((m) => m.kind === 'document')) {
      errors.push('Facebook Pages do not support PDF document attachments.');
    }
    const videos = media.filter((m) => m.kind === 'video');
    const images = media.filter((m) => m.kind === 'image');
    if (videos.length > 0 && images.length > 0) {
      errors.push('Facebook Pages do not allow mixing images and video in the same post.');
    }
    if (videos.length > 1) errors.push('Facebook supports 1 video per post.');
    if (images.length > 10) errors.push('Facebook supports up to 10 images per post.');
    return errors;
  },

  async publish(config: AppConfig, account: DecryptedAccount, input: PublishInput): Promise<PublishResult> {
    const v = config.platforms.metaGraphVersion;
    const base = `https://graph.facebook.com/${v}/${encodeURIComponent(account.externalId)}`;
    const message = composeCaptionWithHashtags(input.caption, input.hashtags);
    const images = input.media
      .map((m, i) => ({ asset: m, url: input.signedMediaUrls[i] }))
      .filter((x) => x.asset.kind === 'image');
    const videos = input.media
      .map((m, i) => ({ asset: m, url: input.signedMediaUrls[i] }))
      .filter((x) => x.asset.kind === 'video');

    if ((images.length > 0 || videos.length > 0) && !config.publicBaseUrl.startsWith('https://')) {
      throw new PlatformError({
        kind: 'validation',
        code: 'https_required',
        message: 'Facebook media publishing requires a publicly reachable HTTPS PUBLIC_BASE_URL.',
        actionableHint: 'Set PUBLIC_BASE_URL=https://social.themoralcoalition.org in .env.',
      });
    }
    if (videos.length === 1) {
      input.markFinalPublishStarted();
      const res = await safeFetch(`${base}/videos`, {
        method: 'POST',
        platformName: 'Facebook Video',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          file_url: videos[0].url,
          description: message,
          title: input.title || undefined,
          access_token: account.accessToken,
        }),
        timeoutMs: 90_000,
      });
      if (!res.ok) throw classifyHttpFailure('Facebook Video', res);
      const id = String((res.json as Record<string, unknown>).id || '');
      return {
        remotePostId: id,
        remotePostUrl: `https://www.facebook.com/${account.externalId}/videos/${id}`,
      };
    }

    if (images.length === 1) {
      input.markFinalPublishStarted();
      const res = await safeFetch(`${base}/photos`, {
        method: 'POST',
        platformName: 'Facebook Photo',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: images[0].url,
          caption: input.link ? `${message}\n\n${input.link}`.trim() : message,
          published: true,
          access_token: account.accessToken,
        }),
      });
      if (!res.ok) throw classifyHttpFailure('Facebook Photo', res);
      const j = res.json as Record<string, unknown>;
      const postId = String(j.post_id || j.id || '');
      return {
        remotePostId: postId,
        remotePostUrl: `https://www.facebook.com/${postId}`,
      };
    }

    if (images.length > 1) {
      // Multi-photo: upload unpublished media items first, then publish feed post with attached_media
      const attached: Array<{ media_fbid: string }> = [];
      for (const img of images) {
        const upRes = await safeFetch(`${base}/photos`, {
          method: 'POST',
          platformName: 'Facebook Photo Upload',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            url: img.url,
            published: false,
            access_token: account.accessToken,
          }),
        });
        if (!upRes.ok) throw classifyHttpFailure('Facebook Photo Upload', upRes);
        attached.push({ media_fbid: String((upRes.json as Record<string, unknown>).id) });
      }
      input.markFinalPublishStarted();
      const res = await safeFetch(`${base}/feed`, {
        method: 'POST',
        platformName: 'Facebook Pages',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: input.link ? `${message}\n\n${input.link}`.trim() : message,
          attached_media: attached,
          access_token: account.accessToken,
        }),
      });
      if (!res.ok) throw classifyHttpFailure('Facebook Pages', res);
      const postId = String((res.json as Record<string, unknown>).id || '');
      return { remotePostId: postId, remotePostUrl: `https://www.facebook.com/${postId}` };
    }

    // Text / link post
    input.markFinalPublishStarted();
    const res = await safeFetch(`${base}/feed`, {
      method: 'POST',
      platformName: 'Facebook Pages',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message,
        link: input.link || undefined,
        access_token: account.accessToken,
      }),
    });
    if (!res.ok) throw classifyHttpFailure('Facebook Pages', res);
    const postId = String((res.json as Record<string, unknown>).id || '');
    return { remotePostId: postId, remotePostUrl: `https://www.facebook.com/${postId}` };
  },

  async fetchAnalytics(config: AppConfig, account: DecryptedAccount): Promise<AnalyticsItem[]> {
    const v = config.platforms.metaGraphVersion;
    const today = new Date().toISOString().slice(0, 10);
    const items: AnalyticsItem[] = [];

    const pageRes = await safeFetch(
      `https://graph.facebook.com/${v}/${encodeURIComponent(account.externalId)}?fields=followers_count,fan_count&access_token=${encodeURIComponent(account.accessToken)}`,
      { platformName: 'Facebook Analytics' }
    );
    let followers: number | null = null;
    if (pageRes.ok && pageRes.json && typeof pageRes.json === 'object') {
      const pj = pageRes.json as Record<string, unknown>;
      followers = Number(pj.followers_count ?? pj.fan_count ?? 0);
    }
    items.push({
      remotePostId: '__account__',
      metricDate: today,
      publishedAtUtc: null,
      impressions: 0,
      reach: 0,
      views: 0,
      likes: 0,
      comments: 0,
      shares: 0,
      saves: 0,
      clicks: 0,
      followers,
    });

    const postsRes = await safeFetch(
      `https://graph.facebook.com/${v}/${encodeURIComponent(account.externalId)}/posts?fields=id,created_time,shares,reactions.summary(total_count),comments.summary(total_count)&limit=25&access_token=${encodeURIComponent(account.accessToken)}`,
      { platformName: 'Facebook Posts Analytics' }
    );
    if (!postsRes.ok) throw classifyHttpFailure('Facebook Analytics', postsRes);
    const posts = ((postsRes.json as Record<string, unknown>)?.data || []) as Array<Record<string, unknown>>;
    for (const p of posts) {
      const reactions = ((p.reactions as Record<string, unknown>)?.summary as Record<string, unknown>)?.total_count;
      const comments = ((p.comments as Record<string, unknown>)?.summary as Record<string, unknown>)?.total_count;
      const shares = (p.shares as Record<string, unknown>)?.count;
      items.push({
        remotePostId: String(p.id),
        metricDate: today,
        publishedAtUtc: typeof p.created_time === 'string' ? p.created_time : null,
        impressions: 0,
        reach: 0,
        views: 0,
        likes: Number(reactions || 0),
        comments: Number(comments || 0),
        shares: Number(shares || 0),
        saves: 0,
        clicks: 0,
        followers,
      });
    }
    return items;
  },
};
