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

const IG_SCOPES = [
  'instagram_basic',
  'instagram_content_publish',
  'instagram_manage_insights',
  'pages_show_list',
  'pages_read_engagement',
  'business_management',
];

async function pollContainerReady(
  v: string,
  containerId: string,
  accessToken: string,
  maxPolls = 20
): Promise<void> {
  for (let i = 0; i < maxPolls; i++) {
    const res = await safeFetch(
      `https://graph.facebook.com/${v}/${encodeURIComponent(containerId)}?fields=status_code,status&access_token=${encodeURIComponent(accessToken)}`,
      { platformName: 'Instagram Media Status' }
    );
    if (!res.ok) throw classifyHttpFailure('Instagram Media Status', res);
    const j = res.json as Record<string, unknown>;
    const status = String(j.status_code || '');
    if (status === 'FINISHED' || status === 'PUBLISHED') return;
    if (status === 'ERROR' || status === 'EXPIRED') {
      throw new PlatformError({
        kind: 'validation',
        code: `ig_container_${status.toLowerCase()}`,
        message: `Instagram container failed processing: ${String(j.status || status)}`,
        actionableHint: 'Ensure image aspect ratio is 4:5 to 1.91:1 (JPEG/PNG) or video is H.264 MP4, and that PUBLIC_BASE_URL is reachable over HTTPS.',
      });
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new PlatformError({
    kind: 'transient',
    code: 'ig_container_pending',
    message: 'Instagram media container is still processing.',
    actionableHint: 'The container ID is saved; the scheduler will poll and publish automatically on retry.',
  });
}

export const instagramAdapter: PlatformAdapter = {
  capabilities: {
    id: 'instagram',
    name: 'Instagram',
    supportTier: 'dev_mode_free',
    tierLabel: 'Free · Business/Creator Required',
    authMode: 'oauth2',
    maxTextLength: 2200,
    maxImages: 10,
    maxVideoSizeMb: 300,
    supportsTextOnly: false,
    supportsImages: true,
    supportsCarousel: true,
    supportsVideo: true,
    supportsLink: false,
    supportsTitle: false,
    supportsAnalytics: true,
    supportsTokenRefresh: true,
    tokenLifespanNote: '60-day long-lived token auto-refreshed by scheduler (must be ≥24h old and not yet expired).',
    apiCostNote: '$0 — Free Meta Graph API.',
    approvalNote: 'Requires Professional (Business/Creator) account linked to a Facebook Page. Dev Mode works for your role accounts; App Review required for external users.',
    rateLimitNote: '100 API-published posts per 24h rolling window; ~200 calls/hr.',
    verificationStatus: 'mock_tested',
  },

  isConfigured: (cfg) => Boolean(cfg.platforms.instagramAppId && cfg.platforms.instagramAppSecret),
  missingConfigKeys: (cfg) => [
    ...(!cfg.platforms.instagramAppId ? ['META_APP_ID / INSTAGRAM_APP_ID'] : []),
    ...(!cfg.platforms.instagramAppSecret ? ['META_APP_SECRET / INSTAGRAM_APP_SECRET'] : []),
  ],

  getAuthorizationUrl(config: AppConfig, params: OAuthStartParams): string {
    const v = config.platforms.metaGraphVersion;
    const u = new URL(`https://www.facebook.com/${v}/dialog/oauth`);
    u.searchParams.set('client_id', config.platforms.instagramAppId);
    u.searchParams.set('redirect_uri', params.redirectUri);
    u.searchParams.set('scope', IG_SCOPES.join(','));
    u.searchParams.set('state', params.state);
    u.searchParams.set('response_type', 'code');
    return u.toString();
  },

  async exchangeOAuthCode(config, { code, redirectUri }): Promise<OAuthCallbackResult> {
    const v = config.platforms.metaGraphVersion;
    const shortRes = await safeFetch(
      `https://graph.facebook.com/${v}/oauth/access_token?` +
        new URLSearchParams({
          client_id: config.platforms.instagramAppId,
          client_secret: config.platforms.instagramAppSecret,
          redirect_uri: redirectUri,
          code,
        }).toString(),
      { platformName: 'Instagram OAuth' }
    );
    if (!shortRes.ok) throw classifyHttpFailure('Instagram OAuth', shortRes);
    const shortTok = String((shortRes.json as Record<string, unknown>).access_token || '');

    const longRes = await safeFetch(
      `https://graph.facebook.com/${v}/oauth/access_token?` +
        new URLSearchParams({
          grant_type: 'fb_exchange_token',
          client_id: config.platforms.instagramAppId,
          client_secret: config.platforms.instagramAppSecret,
          fb_exchange_token: shortTok,
        }).toString(),
      { platformName: 'Instagram Long-Lived Token' }
    );
    if (!longRes.ok) throw classifyHttpFailure('Instagram Token Exchange', longRes);
    const longJson = longRes.json as Record<string, unknown>;
    const longToken = String(longJson.access_token || '');
    const expiresIn = Number(longJson.expires_in || 60 * 86400);

    const pagesRes = await safeFetch(
      `https://graph.facebook.com/${v}/me/accounts?fields=id,name,instagram_business_account{id,username,name,profile_picture_url}&limit=100&access_token=${encodeURIComponent(longToken)}`,
      { platformName: 'Instagram Business Discovery' }
    );
    if (!pagesRes.ok) throw classifyHttpFailure('Instagram Business Discovery', pagesRes);
    const pages = ((pagesRes.json as Record<string, unknown>)?.data || []) as Array<Record<string, unknown>>;
    const found = pages
      .map((p) => p.instagram_business_account as Record<string, unknown> | undefined)
      .filter((ig): ig is Record<string, unknown> => Boolean(ig && ig.id));

    if (found.length === 0) {
      throw new PlatformError({
        kind: 'validation',
        code: 'no_ig_business_account',
        message: 'No linked Instagram Business or Creator account found.',
        actionableHint: 'Convert your Instagram account to Business/Creator and link it to a Facebook Page you manage.',
      });
    }

    return {
      accounts: found.map((ig) => ({
        accountType: 'business',
        externalId: String(ig.id),
        handle: String(ig.username || ig.id),
        displayName: String(ig.name || `@${ig.username || ig.id}`),
        avatarUrl: typeof ig.profile_picture_url === 'string' ? ig.profile_picture_url : undefined,
        accessToken: longToken,
        refreshToken: null,
        tokenExpiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
        scopes: IG_SCOPES.join(','),
      })),
    };
  },

  validateDraft({ caption, media }) {
    const errors: string[] = [];
    if (media.length === 0) {
      errors.push('Instagram requires at least 1 image or video.');
    }
    errors.push(
      ...validateMediaSpecs(media, {
        platformName: 'Instagram',
        allowedImageMimes: ['image/jpeg'],
        maxImageBytes: 8 * 1024 * 1024,
        minImageWidth: 320,
        minImageAspect: 0.8,
        maxImageAspect: 1.91,
        allowedVideoMimes: ['video/mp4', 'video/quicktime'],
        maxVideoBytes: 300 * 1024 * 1024,
        maxTotalItems: 10,
      })
    );
    if (caption.length > 2200) errors.push('Instagram captions are limited to 2,200 characters.');
    return errors;
  },

  async refreshToken(config: AppConfig, account: DecryptedAccount): Promise<TokenRefreshResult> {
    const v = config.platforms.metaGraphVersion;
    const res = await safeFetch(
      `https://graph.facebook.com/${v}/oauth/access_token?` +
        new URLSearchParams({
          grant_type: 'fb_exchange_token',
          client_id: config.platforms.instagramAppId,
          client_secret: config.platforms.instagramAppSecret,
          fb_exchange_token: account.accessToken,
        }).toString(),
      { platformName: 'Instagram Token Refresh' }
    );
    if (!res.ok) throw classifyHttpFailure('Instagram Token Refresh', res);
    const j = res.json as Record<string, unknown>;
    return {
      accessToken: String(j.access_token || account.accessToken),
      refreshToken: null,
      expiresAt: new Date(Date.now() + Number(j.expires_in || 60 * 86400) * 1000).toISOString(),
    };
  },

  async publish(config: AppConfig, account: DecryptedAccount, input: PublishInput): Promise<PublishResult> {
    const v = config.platforms.metaGraphVersion;
    const base = `https://graph.facebook.com/${v}/${encodeURIComponent(account.externalId)}`;
    const caption = composeCaptionWithHashtags(input.caption, input.hashtags).slice(0, 2200);

    if (input.media.length === 0) {
      throw new PlatformError({
        kind: 'validation',
        code: 'ig_media_required',
        message: 'Instagram requires at least one image or video.',
        actionableHint: 'Attach an image or video before publishing to Instagram.',
      });
    }

    if (!config.publicBaseUrl.startsWith('https://')) {
      throw new PlatformError({
        kind: 'validation',
        code: 'https_required',
        message: 'Instagram publishing requires a publicly reachable HTTPS PUBLIC_BASE_URL so Meta can fetch media.',
        actionableHint: 'Set PUBLIC_BASE_URL=https://social.themoralcoalition.org in .env.',
      });
    }

    const resume = (input.options._resume as Record<string, unknown> | undefined) || {};
    let containerId = typeof resume.igContainerId === 'string' ? resume.igContainerId : '';

    if (!containerId) {
      if (input.media.length === 1) {
        const m = input.media[0];
        const url = input.signedMediaUrls[0];
        const payload: Record<string, unknown> = {
          caption,
          access_token: account.accessToken,
        };
        if (m.kind === 'video') {
          payload.media_type = 'REELS';
          payload.video_url = url;
        } else {
          payload.image_url = url;
          if (m.alt_text) payload.alt_text = m.alt_text.slice(0, 1000);
        }
        const cRes = await safeFetch(`${base}/media`, {
          method: 'POST',
          platformName: 'Instagram Container',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        if (!cRes.ok) throw classifyHttpFailure('Instagram Container', cRes);
        containerId = String((cRes.json as Record<string, unknown>).id || '');
      } else {
        // Carousel: create child item containers, then parent CAROUSEL container
        const childIds: string[] = [];
        for (let i = 0; i < input.media.length; i++) {
          const m = input.media[i];
          const url = input.signedMediaUrls[i];
          const payload: Record<string, unknown> = {
            is_carousel_item: true,
            access_token: account.accessToken,
          };
          if (m.kind === 'video') {
            payload.media_type = 'VIDEO';
            payload.video_url = url;
          } else {
            payload.image_url = url;
          }
          const chRes = await safeFetch(`${base}/media`, {
            method: 'POST',
            platformName: 'Instagram Carousel Item',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
          if (!chRes.ok) throw classifyHttpFailure('Instagram Carousel Item', chRes);
          childIds.push(String((chRes.json as Record<string, unknown>).id));
        }
        const parentRes = await safeFetch(`${base}/media`, {
          method: 'POST',
          platformName: 'Instagram Carousel Container',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            media_type: 'CAROUSEL',
            children: childIds.join(','),
            caption,
            access_token: account.accessToken,
          }),
        });
        if (!parentRes.ok) throw classifyHttpFailure('Instagram Carousel Container', parentRes);
        containerId = String((parentRes.json as Record<string, unknown>).id || '');
      }
      input.saveResumeState({ igContainerId: containerId });
    }

    try {
      await pollContainerReady(v, containerId, account.accessToken);
    } catch (err) {
      if (err instanceof PlatformError && (err.code === 'ig_container_error' || err.code === 'ig_container_expired')) {
        input.saveResumeState({ igContainerId: '' });
      }
      throw err;
    }

    input.markFinalPublishStarted();
    const pubRes = await safeFetch(`${base}/media_publish`, {
      method: 'POST',
      platformName: 'Instagram Publish',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        creation_id: containerId,
        access_token: account.accessToken,
      }),
    });
    if (!pubRes.ok) throw classifyHttpFailure('Instagram Publish', pubRes);
    const mediaId = String((pubRes.json as Record<string, unknown>).id || '');

    let permalink = `https://www.instagram.com/${encodeURIComponent(account.handle)}/`;
    try {
      const pRes = await safeFetch(
        `https://graph.facebook.com/${v}/${encodeURIComponent(mediaId)}?fields=permalink&access_token=${encodeURIComponent(account.accessToken)}`,
        { platformName: 'Instagram Permalink' }
      );
      if (pRes.ok && typeof (pRes.json as Record<string, unknown>)?.permalink === 'string') {
        permalink = String((pRes.json as Record<string, unknown>).permalink);
      }
    } catch {
      // Non-fatal
    }

    return { remotePostId: mediaId, remotePostUrl: permalink };
  },

  async fetchAnalytics(config: AppConfig, account: DecryptedAccount): Promise<AnalyticsItem[]> {
    const v = config.platforms.metaGraphVersion;
    const today = new Date().toISOString().slice(0, 10);
    const items: AnalyticsItem[] = [];

    const profRes = await safeFetch(
      `https://graph.facebook.com/${v}/${encodeURIComponent(account.externalId)}?fields=followers_count&access_token=${encodeURIComponent(account.accessToken)}`,
      { platformName: 'Instagram Analytics' }
    );
    let followers: number | null = null;
    if (profRes.ok && profRes.json && typeof profRes.json === 'object') {
      followers = Number((profRes.json as Record<string, unknown>).followers_count ?? 0);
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

    const mediaRes = await safeFetch(
      `https://graph.facebook.com/${v}/${encodeURIComponent(account.externalId)}/media?fields=id,timestamp,like_count,comments_count&limit=25&access_token=${encodeURIComponent(account.accessToken)}`,
      { platformName: 'Instagram Media' }
    );
    if (!mediaRes.ok) throw classifyHttpFailure('Instagram Media', mediaRes);
    const mediaList = ((mediaRes.json as Record<string, unknown>)?.data || []) as Array<Record<string, unknown>>;
    for (const m of mediaList) {
      let views = 0;
      let reach = 0;
      let saves = 0;
      let shares = 0;
      try {
        const insRes = await safeFetch(
          `https://graph.facebook.com/${v}/${encodeURIComponent(String(m.id))}/insights?metric=reach,saved,shares,views&access_token=${encodeURIComponent(account.accessToken)}`,
          { platformName: 'Instagram Insights' }
        );
        if (insRes.ok && insRes.json && typeof insRes.json === 'object') {
          const data = ((insRes.json as Record<string, unknown>).data || []) as Array<Record<string, unknown>>;
          for (const d of data) {
            const val = Number((((d.values || []) as Array<Record<string, unknown>>)[0]?.value) || 0);
            if (d.name === 'reach') reach = val;
            if (d.name === 'saved') saves = val;
            if (d.name === 'shares') shares = val;
            if (d.name === 'views') views = val;
          }
        }
      } catch {
        // Basic counts still captured
      }
      items.push({
        remotePostId: String(m.id),
        metricDate: today,
        publishedAtUtc: typeof m.timestamp === 'string' ? m.timestamp : null,
        impressions: views,
        reach,
        views,
        likes: Number(m.like_count || 0),
        comments: Number(m.comments_count || 0),
        shares,
        saves,
        clicks: 0,
        followers,
      });
    }
    return items;
  },
};
