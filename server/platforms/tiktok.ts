import fs from 'node:fs';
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
  type TokenRefreshResult,
} from './types.js';

const TIKTOK_SCOPES = ['user.info.basic', 'video.publish', 'video.list'];

export interface TikTokCreatorInfo {
  creatorAvatarUrl?: string;
  creatorUsername?: string;
  creatorNickname?: string;
  privacyLevelOptions: string[];
  commentDisabled: boolean;
  duetDisabled: boolean;
  stitchDisabled: boolean;
  maxVideoPostDurationSec: number;
}

function hasTikTokError(res: { ok: boolean; json: unknown }): boolean {
  if (!res.ok) return true;
  const err = (res.json as Record<string, unknown> | null)?.error as Record<string, unknown> | undefined;
  return Boolean(err && typeof err.code === 'string' && err.code !== 'ok');
}

/**
 * Queries TikTok creator_info endpoint — MANDATORY for passing TikTok Content Posting API audit.
 */
export async function queryTikTokCreatorInfo(accessToken: string): Promise<TikTokCreatorInfo> {
  const res = await safeFetch('https://open.tiktokapis.com/v2/post/publish/creator_info/query/', {
    method: 'POST',
    platformName: 'TikTok Creator Info',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
    },
    body: '{}',
  });
  if (hasTikTokError(res)) throw classifyHttpFailure('TikTok Creator Info', res);
  const data = ((res.json as Record<string, unknown>)?.data || {}) as Record<string, unknown>;
  return {
    creatorAvatarUrl: typeof data.creator_avatar_url === 'string' ? data.creator_avatar_url : undefined,
    creatorUsername: typeof data.creator_username === 'string' ? data.creator_username : undefined,
    creatorNickname: typeof data.creator_nickname === 'string' ? data.creator_nickname : undefined,
    privacyLevelOptions: Array.isArray(data.privacy_level_options)
      ? data.privacy_level_options.map(String)
      : ['SELF_ONLY'],
    commentDisabled: Boolean(data.comment_disabled),
    duetDisabled: Boolean(data.duet_disabled),
    stitchDisabled: Boolean(data.stitch_disabled),
    maxVideoPostDurationSec: Number(data.max_video_post_duration_sec || 600),
  };
}

export const tiktokAdapter: PlatformAdapter = {
  capabilities: {
    id: 'tiktok',
    name: 'TikTok',
    supportTier: 'approval_required',
    tierLabel: 'Free · Audit Required for Public',
    authMode: 'oauth2',
    maxTextLength: 2200,
    maxImages: 35,
    maxVideoSizeMb: 4096,
    supportsTextOnly: false,
    supportsImages: true,
    supportsCarousel: true,
    supportsVideo: true,
    supportsLink: false,
    supportsTitle: true,
    supportsAnalytics: true,
    supportsTokenRefresh: true,
    tokenLifespanNote: 'Access token expires in 24h; refresh token lasts ~365 days and is auto-refreshed.',
    apiCostNote: '$0 — Free TikTok Content Posting API v2.',
    approvalNote: 'Unaudited apps can ONLY post private (SELF_ONLY) videos/photos (max 5 users/24h). Formal UX audit required for PUBLIC_TO_EVERYONE.',
    rateLimitNote: 'Dynamic per-creator daily posting cap returned by creator_info.',
    verificationStatus: 'mock_tested',
  },

  isConfigured: (cfg) => Boolean(cfg.platforms.tiktokClientKey && cfg.platforms.tiktokClientSecret),
  missingConfigKeys: (cfg) => [
    ...(!cfg.platforms.tiktokClientKey ? ['TIKTOK_CLIENT_KEY'] : []),
    ...(!cfg.platforms.tiktokClientSecret ? ['TIKTOK_CLIENT_SECRET'] : []),
  ],

  getAuthorizationUrl(config: AppConfig, params: OAuthStartParams): string {
    const u = new URL('https://www.tiktok.com/v2/auth/authorize/');
    u.searchParams.set('client_key', config.platforms.tiktokClientKey);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('scope', TIKTOK_SCOPES.join(','));
    u.searchParams.set('redirect_uri', params.redirectUri);
    u.searchParams.set('state', params.state);
    u.searchParams.set('code_challenge', params.codeChallenge);
    u.searchParams.set('code_challenge_method', 'S256');
    return u.toString();
  },

  async exchangeOAuthCode(config, { code, redirectUri, codeVerifier }): Promise<OAuthCallbackResult> {
    const tokRes = await safeFetch('https://open.tiktokapis.com/v2/oauth/token/', {
      method: 'POST',
      platformName: 'TikTok OAuth',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_key: config.platforms.tiktokClientKey,
        client_secret: config.platforms.tiktokClientSecret,
        code,
        grant_type: 'authorization_code',
        redirect_uri: redirectUri,
        code_verifier: codeVerifier || '',
      }).toString(),
    });
    if (!tokRes.ok) throw classifyHttpFailure('TikTok OAuth', tokRes);
    const tok = tokRes.json as Record<string, unknown>;
    const accessToken = String(tok.access_token || '');

    let displayName = 'TikTok Account';
    let handle = String(tok.open_id || '');
    let avatarUrl: string | undefined;
    try {
      const info = await queryTikTokCreatorInfo(accessToken);
      if (info.creatorNickname) displayName = info.creatorNickname;
      if (info.creatorUsername) handle = info.creatorUsername;
      avatarUrl = info.creatorAvatarUrl;
    } catch {
      // fallback
    }

    return {
      accounts: [
        {
          accountType: 'creator',
          externalId: String(tok.open_id || handle),
          handle,
          displayName,
          avatarUrl,
          accessToken,
          refreshToken: typeof tok.refresh_token === 'string' ? tok.refresh_token : null,
          tokenExpiresAt: new Date(Date.now() + Number(tok.expires_in || 86400) * 1000).toISOString(),
          scopes: String(tok.scope || TIKTOK_SCOPES.join(',')),
          status: config.platforms.tiktokAudited ? 'connected' : 'sandbox',
          metadata: { audited: config.platforms.tiktokAudited },
        },
      ],
    };
  },

  validateDraft({ caption, media, options, config }) {
    const errors: string[] = [];
    if (media.length === 0) errors.push('TikTok requires a video or image(s).');
    if (media.some((m) => m.kind === 'document')) errors.push('TikTok does not support PDF documents.');
    const vids = media.filter((m) => m.kind === 'video');
    const imgs = media.filter((m) => m.kind === 'image');
    if (vids.length > 0 && imgs.length > 0) errors.push('TikTok does not allow mixing video and images in the same post.');
    if (vids.length > 1) errors.push('TikTok supports at most 1 video per post.');
    if (imgs.length > 35) errors.push('TikTok supports up to 35 photos per carousel.');
    if (caption.length > 2200) errors.push('TikTok caption limit is 2,200 characters.');
    // TikTok UX Audit Rule: creator MUST explicitly pick a privacy level (never default silently).
    const priv = String(options.privacyLevel || '');
    if (!priv) {
      errors.push('TikTok audit compliance requires manually selecting a privacy level (e.g. SELF_ONLY or PUBLIC_TO_EVERYONE).');
    } else if (!config.platforms.tiktokAudited && priv !== 'SELF_ONLY') {
      errors.push('TikTok app is unaudited (TIKTOK_AUDITED=false): only SELF_ONLY (private) posts are permitted until audit approval.');
    }
    if (!options.confirmedDisclosure) {
      errors.push('Confirm TikTok posting consent & commercial disclosure settings before scheduling.');
    }
    return errors;
  },

  async refreshToken(config: AppConfig, account: DecryptedAccount): Promise<TokenRefreshResult> {
    if (!account.refreshToken) {
      throw new PlatformError({
        kind: 'auth_expired',
        code: 'missing_refresh_token',
        message: 'TikTok refresh token is missing.',
        actionableHint: 'Reconnect TikTok in Accounts.',
      });
    }
    const res = await safeFetch('https://open.tiktokapis.com/v2/oauth/token/', {
      method: 'POST',
      platformName: 'TikTok Token Refresh',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_key: config.platforms.tiktokClientKey,
        client_secret: config.platforms.tiktokClientSecret,
        grant_type: 'refresh_token',
        refresh_token: account.refreshToken,
      }).toString(),
    });
    if (hasTikTokError(res)) throw classifyHttpFailure('TikTok Token Refresh', res);
    const tok = res.json as Record<string, unknown>;
    return {
      accessToken: String(tok.access_token),
      refreshToken: typeof tok.refresh_token === 'string' ? tok.refresh_token : account.refreshToken,
      expiresAt: new Date(Date.now() + Number(tok.expires_in || 86400) * 1000).toISOString(),
    };
  },

  async publish(config: AppConfig, account: DecryptedAccount, input: PublishInput): Promise<PublishResult> {
    const caption = composeCaptionWithHashtags(input.caption, input.hashtags).slice(0, 2200);
    const privacyLevel = String(input.options.privacyLevel || '');
    if (!privacyLevel) {
      throw new PlatformError({
        kind: 'validation',
        code: 'tiktok_privacy_required',
        message: 'TikTok requires an explicitly chosen privacy level.',
        actionableHint: 'Open the post composer, select a TikTok privacy level, and confirm disclosure.',
      });
    }
    if (!config.platforms.tiktokAudited && privacyLevel !== 'SELF_ONLY') {
      throw new PlatformError({
        kind: 'policy_blocked',
        code: 'tiktok_unaudited_private_only',
        message: 'Unaudited TikTok apps can only publish with privacy_level=SELF_ONLY.',
        actionableHint: 'Switch privacy to SELF_ONLY or complete TikTok Content Posting API audit and set TIKTOK_AUDITED=true.',
      });
    }

    const videos = input.media
      .map((m, i) => ({ asset: m, filePath: input.mediaFilePaths[i], signedUrl: input.signedMediaUrls[i] }))
      .filter((x) => x.asset.kind === 'video');
    const images = input.media
      .map((m, i) => ({ asset: m, signedUrl: input.signedMediaUrls[i] }))
      .filter((x) => x.asset.kind === 'image');

    const resume = (input.options._resume as Record<string, unknown> | undefined) || {};
    let publishId = typeof resume.tiktokPublishId === 'string' ? resume.tiktokPublishId : '';

    if (!publishId) {
      if (videos.length >= 1) {
        const vid = videos[0];
        const videoSize = fs.statSync(vid.filePath).size;
        // Single-chunk up to 64 MB, otherwise 10 MB chunks read directly from disk (constant low RAM!)
        const chunkSize = videoSize <= 64 * 1024 * 1024 ? videoSize : 10 * 1024 * 1024;
        const totalChunkCount = Math.max(1, Math.floor(videoSize / chunkSize));

        const initRes = await safeFetch('https://open.tiktokapis.com/v2/post/publish/video/init/', {
          method: 'POST',
          platformName: 'TikTok Video Init',
          headers: {
            Authorization: `Bearer ${account.accessToken}`,
            'Content-Type': 'application/json; charset=UTF-8',
          },
          body: JSON.stringify({
            post_info: {
              title: caption,
              privacy_level: privacyLevel,
              disable_duet: Boolean(input.options.disableDuet),
              disable_comment: Boolean(input.options.disableComment),
              disable_stitch: Boolean(input.options.disableStitch),
              brand_content_toggle: Boolean(input.options.brandContent),
              brand_organic_toggle: Boolean(input.options.brandOrganic),
            },
            source_info: {
              source: 'FILE_UPLOAD',
              video_size: videoSize,
              chunk_size: chunkSize,
              total_chunk_count: totalChunkCount,
            },
          }),
        });
        if (hasTikTokError(initRes)) {
          throw classifyHttpFailure('TikTok Video Init', initRes);
        }
        const initData = ((initRes.json as Record<string, unknown>)?.data || {}) as Record<string, unknown>;
        publishId = String(initData.publish_id || '');
        const uploadUrl = String(initData.upload_url || '');

        // Stream chunks straight from disk via file descriptor (never load whole video into RAM!)
        const fd = fs.openSync(vid.filePath, 'r');
        try {
          for (let idx = 0; idx < totalChunkCount; idx++) {
            if (idx === totalChunkCount - 1) {
              input.markFinalPublishStarted();
            }
            const start = idx * chunkSize;
            const end = idx === totalChunkCount - 1 ? videoSize : start + chunkSize;
            const len = end - start;
            const chunkBuf = Buffer.allocUnsafe(len);
            let bytesRead = 0;
            while (bytesRead < len) {
              const r = fs.readSync(fd, chunkBuf, bytesRead, len - bytesRead, start + bytesRead);
              if (r <= 0) break;
              bytesRead += r;
            }
            const slice = bytesRead === len ? chunkBuf : chunkBuf.subarray(0, bytesRead);
            const putRes = await safeFetch(uploadUrl, {
              method: 'PUT',
              platformName: 'TikTok Video Upload',
              headers: {
                'Content-Type': vid.asset.mime_type,
                'Content-Length': String(slice.length),
                'Content-Range': `bytes ${start}-${start + slice.length - 1}/${videoSize}`,
              },
              body: slice,
              timeoutMs: 180_000,
            });
            if (!putRes.ok) throw classifyHttpFailure('TikTok Video Upload', putRes);
          }
        } finally {
          fs.closeSync(fd);
        }
        // Save publishId ONLY after all chunks upload so retries never poll an incomplete upload.
        if (publishId) input.saveResumeState({ tiktokPublishId: publishId });
      } else if (images.length > 0) {
        if (!config.publicBaseUrl.startsWith('https://')) {
          throw new PlatformError({
            kind: 'validation',
            code: 'https_required',
            message: 'TikTok photo publishing requires a public HTTPS PUBLIC_BASE_URL.',
            actionableHint: 'Configure PUBLIC_BASE_URL=https://social.themoralcoalition.org and verify domain prefix in TikTok Developer Portal.',
          });
        }
        input.markFinalPublishStarted();
        const initRes = await safeFetch('https://open.tiktokapis.com/v2/post/publish/content/init/', {
          method: 'POST',
          platformName: 'TikTok Photo Init',
          headers: {
            Authorization: `Bearer ${account.accessToken}`,
            'Content-Type': 'application/json; charset=UTF-8',
          },
          body: JSON.stringify({
            media_type: 'PHOTO',
            post_mode: 'DIRECT_POST',
            post_info: {
              title: (input.title || caption.slice(0, 90)).slice(0, 90),
              description: caption,
              privacy_level: privacyLevel,
              disable_comment: Boolean(input.options.disableComment),
              auto_add_music: true,
              brand_content_toggle: Boolean(input.options.brandContent),
              brand_organic_toggle: Boolean(input.options.brandOrganic),
            },
            source_info: {
              source: 'PULL_FROM_URL',
              photo_cover_index: 0,
              photo_images: images.map((i) => i.signedUrl),
            },
          }),
        });
        if (hasTikTokError(initRes)) {
          throw classifyHttpFailure('TikTok Photo Init', initRes);
        }
        publishId = String((((initRes.json as Record<string, unknown>)?.data) as Record<string, unknown>)?.publish_id || '');
        input.saveResumeState({ tiktokPublishId: publishId });
      }
    }

    // Poll publish status
    for (let i = 0; i < 12; i++) {
      const stRes = await safeFetch('https://open.tiktokapis.com/v2/post/publish/status/fetch/', {
        method: 'POST',
        platformName: 'TikTok Status',
        headers: {
          Authorization: `Bearer ${account.accessToken}`,
          'Content-Type': 'application/json; charset=UTF-8',
        },
        body: JSON.stringify({ publish_id: publishId }),
      });
      if (!stRes.ok) break;
      const d = ((stRes.json as Record<string, unknown>)?.data || {}) as Record<string, unknown>;
      const status = String(d.status || '');
      if (status === 'PUBLISH_COMPLETE') {
        const publicId = Array.isArray(d.publicaly_available_post_id) ? String(d.publicaly_available_post_id[0] || '') : '';
        return {
          remotePostId: publicId || publishId,
          remotePostUrl: account.handle ? `https://www.tiktok.com/@${encodeURIComponent(account.handle)}` : 'https://www.tiktok.com/',
          meta: { publishId, privacyLevel },
        };
      }
      if (status === 'FAILED') {
        throw new PlatformError({
          kind: 'validation',
          code: 'tiktok_publish_failed',
          message: `TikTok failed processing: ${String(d.fail_reason || 'unknown')}`,
          actionableHint: 'Ensure video codec is H.264/HEVC MP4, meets duration limits, and photo domain is verified in TikTok Developer Portal.',
        });
      }
      await new Promise((r) => setTimeout(r, 2500));
    }

    return {
      remotePostId: publishId,
      remotePostUrl: account.handle ? `https://www.tiktok.com/@${encodeURIComponent(account.handle)}` : 'https://www.tiktok.com/',
      meta: { publishId, privacyLevel, note: 'Accepted by TikTok; final transcoding completes asynchronously.' },
    };
  },

  async fetchAnalytics(_config: AppConfig, account: DecryptedAccount): Promise<AnalyticsItem[]> {
    const today = new Date().toISOString().slice(0, 10);
    const res = await safeFetch(
      'https://open.tiktokapis.com/v2/video/list/?fields=id,create_time,like_count,comment_count,share_count,view_count',
      {
        method: 'POST',
        platformName: 'TikTok Video List',
        headers: {
          Authorization: `Bearer ${account.accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ max_count: 20 }),
      }
    );
    if (hasTikTokError(res)) throw classifyHttpFailure('TikTok Analytics', res);
    const videos = ((((res.json as Record<string, unknown>)?.data) as Record<string, unknown>)?.videos || []) as Array<
      Record<string, unknown>
    >;
    return videos.map((v) => ({
      remotePostId: String(v.id),
      metricDate: today,
      publishedAtUtc: typeof v.create_time === 'number' ? new Date(v.create_time * 1000).toISOString() : null,
      impressions: Number(v.view_count || 0),
      reach: 0,
      views: Number(v.view_count || 0),
      likes: Number(v.like_count || 0),
      comments: Number(v.comment_count || 0),
      shares: Number(v.share_count || 0),
      saves: 0,
      clicks: 0,
      followers: null,
    }));
  },
};
