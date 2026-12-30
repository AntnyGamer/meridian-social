import type { AppConfig } from '../config.js';
import { classifyHttpFailure, safeFetch } from './http.js';
import {
  appendLinkIfMissing,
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

const THREADS_SCOPES = [
  'threads_basic',
  'threads_content_publish',
  'threads_manage_insights',
];

async function pollThreadsContainer(
  v: string,
  containerId: string,
  accessToken: string,
  maxPolls = 18
): Promise<void> {
  for (let i = 0; i < maxPolls; i++) {
    const res = await safeFetch(
      `https://graph.threads.net/${v}/${encodeURIComponent(containerId)}?fields=status,error_message&access_token=${encodeURIComponent(accessToken)}`,
      { platformName: 'Threads Container Status' }
    );
    if (!res.ok) throw classifyHttpFailure('Threads Status', res);
    const j = res.json as Record<string, unknown>;
    const st = String(j.status || '');
    if (st === 'FINISHED' || st === 'PUBLISHED') return;
    if (st === 'ERROR' || st === 'EXPIRED') {
      throw new PlatformError({
        kind: 'validation',
        code: `threads_${st.toLowerCase()}`,
        message: `Threads container error: ${String(j.error_message || st)}`,
        actionableHint: 'Verify media format/aspect ratio and HTTPS reachability of PUBLIC_BASE_URL.',
      });
    }
    await new Promise((r) => setTimeout(r, 2500));
  }
  throw new PlatformError({
    kind: 'transient',
    code: 'threads_container_pending',
    message: 'Threads media container is still processing.',
    actionableHint: 'Container ID is saved; retry resumes automatically.',
  });
}

export const threadsAdapter: PlatformAdapter = {
  capabilities: {
    id: 'threads',
    name: 'Threads',
    supportTier: 'dev_mode_free',
    tierLabel: 'Free · Dev Mode for Testers',
    authMode: 'oauth2',
    maxTextLength: 500,
    maxImages: 20,
    maxVideoSizeMb: 500,
    supportsTextOnly: true,
    supportsImages: true,
    supportsCarousel: true,
    supportsVideo: true,
    supportsLink: true,
    supportsTitle: false,
    supportsAnalytics: true,
    supportsTokenRefresh: true,
    tokenLifespanNote: '60-day long-lived token auto-refreshed via th_refresh_token.',
    apiCostNote: '$0 — Free Meta Threads API.',
    approvalNote: 'Works in Development Mode for assigned Threads Tester accounts. App Review required for external users.',
    rateLimitNote: '250 published posts and 1,000 replies per 24h.',
    verificationStatus: 'mock_tested',
  },

  isConfigured: (cfg) => Boolean(cfg.platforms.threadsAppId && cfg.platforms.threadsAppSecret),
  missingConfigKeys: (cfg) => [
    ...(!cfg.platforms.threadsAppId ? ['THREADS_APP_ID'] : []),
    ...(!cfg.platforms.threadsAppSecret ? ['THREADS_APP_SECRET'] : []),
  ],

  getAuthorizationUrl(config: AppConfig, params: OAuthStartParams): string {
    const u = new URL('https://threads.net/oauth/authorize');
    u.searchParams.set('client_id', config.platforms.threadsAppId);
    u.searchParams.set('redirect_uri', params.redirectUri);
    u.searchParams.set('scope', THREADS_SCOPES.join(','));
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('state', params.state);
    return u.toString();
  },

  async exchangeOAuthCode(config, { code, redirectUri }): Promise<OAuthCallbackResult> {
    const v = config.platforms.threadsGraphVersion;
    const shortRes = await safeFetch('https://graph.threads.net/oauth/access_token', {
      method: 'POST',
      platformName: 'Threads OAuth',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: config.platforms.threadsAppId,
        client_secret: config.platforms.threadsAppSecret,
        grant_type: 'authorization_code',
        redirect_uri: redirectUri,
        code,
      }).toString(),
    });
    if (!shortRes.ok) throw classifyHttpFailure('Threads OAuth', shortRes);
    const shortJson = shortRes.json as Record<string, unknown>;
    const shortToken = String(shortJson.access_token || '');

    const longRes = await safeFetch(
      `https://graph.threads.net/access_token?` +
        new URLSearchParams({
          grant_type: 'th_exchange_token',
          client_secret: config.platforms.threadsAppSecret,
          access_token: shortToken,
        }).toString(),
      { platformName: 'Threads Token Exchange' }
    );
    if (!longRes.ok) throw classifyHttpFailure('Threads Token Exchange', longRes);
    const longJson = longRes.json as Record<string, unknown>;
    const longToken = String(longJson.access_token || shortToken);
    const expiresIn = Number(longJson.expires_in || 60 * 86400);

    const meRes = await safeFetch(
      `https://graph.threads.net/${v}/me?fields=id,username,name,threads_profile_picture_url&access_token=${encodeURIComponent(longToken)}`,
      { platformName: 'Threads Profile' }
    );
    if (!meRes.ok) throw classifyHttpFailure('Threads Profile', meRes);
    const me = meRes.json as Record<string, unknown>;

    return {
      accounts: [
        {
          accountType: 'profile',
          externalId: String(me.id),
          handle: String(me.username || me.id),
          displayName: String(me.name || `@${me.username || me.id}`),
          avatarUrl: typeof me.threads_profile_picture_url === 'string' ? me.threads_profile_picture_url : undefined,
          accessToken: longToken,
          refreshToken: null,
          tokenExpiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
          scopes: THREADS_SCOPES.join(','),
        },
      ],
    };
  },

  validateDraft({ caption, link, media }) {
    const errors: string[] = [];
    const text = appendLinkIfMissing(caption, link);
    if (!text.trim() && media.length === 0) errors.push('Threads requires text or media.');
    errors.push(
      ...validateMediaSpecs(media, {
        platformName: 'Threads',
        allowedImageMimes: ['image/jpeg', 'image/png'],
        maxImageBytes: 8 * 1024 * 1024,
        minImageWidth: 320,
        minImageAspect: 0.1,
        maxImageAspect: 10,
        allowedVideoMimes: ['video/mp4', 'video/quicktime'],
        maxVideoBytes: 1024 * 1024 * 1024,
        maxTotalItems: 20,
      })
    );
    if (text.length > 500) errors.push(`Threads text limit is 500 characters (currently ${text.length}).`);
    return errors;
  },

  async refreshToken(_config: AppConfig, account: DecryptedAccount): Promise<TokenRefreshResult> {
    const res = await safeFetch(
      `https://graph.threads.net/refresh_access_token?` +
        new URLSearchParams({
          grant_type: 'th_refresh_token',
          access_token: account.accessToken,
        }).toString(),
      { platformName: 'Threads Token Refresh' }
    );
    if (!res.ok) throw classifyHttpFailure('Threads Token Refresh', res);
    const j = res.json as Record<string, unknown>;
    return {
      accessToken: String(j.access_token || account.accessToken),
      refreshToken: null,
      expiresAt: new Date(Date.now() + Number(j.expires_in || 60 * 86400) * 1000).toISOString(),
    };
  },

  async publish(config: AppConfig, account: DecryptedAccount, input: PublishInput): Promise<PublishResult> {
    const v = config.platforms.threadsGraphVersion;
    const base = `https://graph.threads.net/${v}/${encodeURIComponent(account.externalId)}`;
    const text = appendLinkIfMissing(composeCaptionWithHashtags(input.caption, input.hashtags), input.link).slice(0, 500);
    const replyControl = typeof input.options.replyControl === 'string' ? input.options.replyControl : undefined;

    if (input.media.length > 0 && !config.publicBaseUrl.startsWith('https://')) {
      throw new PlatformError({
        kind: 'validation',
        code: 'https_required',
        message: 'Threads media publishing requires a publicly reachable HTTPS PUBLIC_BASE_URL so Meta can fetch media.',
        actionableHint: 'Set PUBLIC_BASE_URL=https://social.themoralcoalition.org in .env.',
      });
    }

    const resume = (input.options._resume as Record<string, unknown> | undefined) || {};
    let containerId = typeof resume.threadsContainerId === 'string' ? resume.threadsContainerId : '';

    if (!containerId) {
      if (input.media.length === 0) {
        const res = await safeFetch(`${base}/threads`, {
          method: 'POST',
          platformName: 'Threads Container',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            media_type: 'TEXT',
            text,
            link_attachment: input.link || undefined,
            reply_control: replyControl,
            access_token: account.accessToken,
          }),
        });
        if (!res.ok) throw classifyHttpFailure('Threads Container', res);
        containerId = String((res.json as Record<string, unknown>).id || '');
      } else if (input.media.length === 1) {
        const m = input.media[0];
        const url = input.signedMediaUrls[0];
        const body: Record<string, unknown> = {
          media_type: m.kind === 'video' ? 'VIDEO' : 'IMAGE',
          text,
          reply_control: replyControl,
          access_token: account.accessToken,
        };
        if (m.kind === 'video') body.video_url = url;
        else {
          body.image_url = url;
          if (m.alt_text) body.alt_text = m.alt_text.slice(0, 1000);
        }
        const res = await safeFetch(`${base}/threads`, {
          method: 'POST',
          platformName: 'Threads Container',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        if (!res.ok) throw classifyHttpFailure('Threads Container', res);
        containerId = String((res.json as Record<string, unknown>).id || '');
      } else {
        const childIds: string[] = [];
        for (let i = 0; i < input.media.length; i++) {
          const m = input.media[i];
          const url = input.signedMediaUrls[i];
          const payload: Record<string, unknown> = {
            media_type: m.kind === 'video' ? 'VIDEO' : 'IMAGE',
            is_carousel_item: true,
            access_token: account.accessToken,
          };
          if (m.kind === 'video') payload.video_url = url;
          else payload.image_url = url;
          const chRes = await safeFetch(`${base}/threads`, {
            method: 'POST',
            platformName: 'Threads Carousel Item',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
          if (!chRes.ok) throw classifyHttpFailure('Threads Carousel Item', chRes);
          childIds.push(String((chRes.json as Record<string, unknown>).id));
        }
        const pRes = await safeFetch(`${base}/threads`, {
          method: 'POST',
          platformName: 'Threads Carousel Container',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            media_type: 'CAROUSEL',
            children: childIds.join(','),
            text,
            reply_control: replyControl,
            access_token: account.accessToken,
          }),
        });
        if (!pRes.ok) throw classifyHttpFailure('Threads Carousel', pRes);
        containerId = String((pRes.json as Record<string, unknown>).id || '');
      }
      input.saveResumeState({ threadsContainerId: containerId });
    }

    if (input.media.length > 0) {
      try {
        await pollThreadsContainer(v, containerId, account.accessToken);
      } catch (err) {
        if (err instanceof PlatformError && (err.code === 'threads_error' || err.code === 'threads_expired')) {
          input.saveResumeState({ threadsContainerId: '' });
        }
        throw err;
      }
    }

    input.markFinalPublishStarted();
    const pubRes = await safeFetch(`${base}/threads_publish`, {
      method: 'POST',
      platformName: 'Threads Publish',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ creation_id: containerId, access_token: account.accessToken }),
    });
    if (!pubRes.ok) throw classifyHttpFailure('Threads Publish', pubRes);
    const id = String((pubRes.json as Record<string, unknown>).id || '');

    let permalink = `https://www.threads.net/@${encodeURIComponent(account.handle)}`;
    try {
      const pRes = await safeFetch(
        `https://graph.threads.net/${v}/${encodeURIComponent(id)}?fields=permalink&access_token=${encodeURIComponent(account.accessToken)}`,
        { platformName: 'Threads Permalink' }
      );
      if (pRes.ok && typeof (pRes.json as Record<string, unknown>)?.permalink === 'string') {
        permalink = String((pRes.json as Record<string, unknown>).permalink);
      }
    } catch {
      // Non-fatal
    }

    return { remotePostId: id, remotePostUrl: permalink };
  },

  async fetchAnalytics(config: AppConfig, account: DecryptedAccount): Promise<AnalyticsItem[]> {
    const v = config.platforms.threadsGraphVersion;
    const today = new Date().toISOString().slice(0, 10);
    const items: AnalyticsItem[] = [];

    let followers: number | null = null;
    try {
      const uRes = await safeFetch(
        `https://graph.threads.net/${v}/${encodeURIComponent(account.externalId)}/threads_insights?metric=followers_count&access_token=${encodeURIComponent(account.accessToken)}`,
        { platformName: 'Threads Insights' }
      );
      if (uRes.ok && uRes.json && typeof uRes.json === 'object') {
        const d = ((uRes.json as Record<string, unknown>).data || []) as Array<Record<string, unknown>>;
        const f = d.find((x) => x.name === 'followers_count');
        const total = (f?.total_value as Record<string, unknown> | undefined)?.value;
        if (typeof total === 'number') followers = total;
      }
    } catch {
      // Optional metric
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

    const listRes = await safeFetch(
      `https://graph.threads.net/${v}/${encodeURIComponent(account.externalId)}/threads?fields=id,timestamp&limit=25&access_token=${encodeURIComponent(account.accessToken)}`,
      { platformName: 'Threads Posts' }
    );
    if (!listRes.ok) throw classifyHttpFailure('Threads Posts', listRes);
    const list = ((listRes.json as Record<string, unknown>)?.data || []) as Array<Record<string, unknown>>;
    for (const post of list) {
      const m: Record<string, number> = { views: 0, likes: 0, replies: 0, reposts: 0, quotes: 0, shares: 0 };
      try {
        const iRes = await safeFetch(
          `https://graph.threads.net/${v}/${encodeURIComponent(String(post.id))}/insights?metric=views,likes,replies,reposts,quotes,shares&access_token=${encodeURIComponent(account.accessToken)}`,
          { platformName: 'Threads Post Insights' }
        );
        if (iRes.ok && iRes.json && typeof iRes.json === 'object') {
          const data = ((iRes.json as Record<string, unknown>).data || []) as Array<Record<string, unknown>>;
          for (const row of data) {
            const val = Number((((row.values || []) as Array<Record<string, unknown>>)[0]?.value) || 0);
            if (typeof row.name === 'string' && row.name in m) m[row.name] = val;
          }
        }
      } catch {
        // continue
      }
      items.push({
        remotePostId: String(post.id),
        metricDate: today,
        publishedAtUtc: typeof post.timestamp === 'string' ? post.timestamp : null,
        impressions: m.views,
        reach: m.views,
        views: m.views,
        likes: m.likes,
        comments: m.replies,
        shares: m.reposts + m.quotes + m.shares,
        saves: 0,
        clicks: 0,
        followers,
      });
    }
    return items;
  },
};
