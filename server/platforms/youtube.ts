import fs from 'node:fs';
import { Readable } from 'node:stream';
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

const SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/yt-analytics.readonly',
];

export const youtubeAdapter: PlatformAdapter = {
  capabilities: {
    id: 'youtube',
    name: 'YouTube & Shorts',
    supportTier: 'dev_mode_free',
    tierLabel: 'Free · 100 Uploads/Day',
    authMode: 'oauth2',
    maxTextLength: 5000,
    maxImages: 0,
    maxVideoSizeMb: 4096,
    supportsTextOnly: false,
    supportsImages: false,
    supportsCarousel: false,
    supportsVideo: true,
    supportsLink: true,
    supportsTitle: true,
    supportsAnalytics: true,
    supportsTokenRefresh: true,
    tokenLifespanNote: 'Offline refresh token lasts indefinitely in Production mode (expires after 7 days while Google OAuth app stays in Testing mode!).',
    apiCostNote: '$0 — Free Google Cloud project quota (dedicated 100 uploads/day + 10,000 general units/day).',
    approvalNote: 'Works immediately for your own test channels. Audit only required to exceed 100 uploads/day.',
    rateLimitNote: '100 videos.insert calls/day; resets midnight Pacific Time.',
    verificationStatus: 'mock_tested',
  },

  isConfigured: (cfg) => Boolean(cfg.platforms.googleClientId && cfg.platforms.googleClientSecret),
  missingConfigKeys: (cfg) => [
    ...(!cfg.platforms.googleClientId ? ['GOOGLE_CLIENT_ID'] : []),
    ...(!cfg.platforms.googleClientSecret ? ['GOOGLE_CLIENT_SECRET'] : []),
  ],

  getAuthorizationUrl(config: AppConfig, params: OAuthStartParams): string {
    const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    u.searchParams.set('client_id', config.platforms.googleClientId);
    u.searchParams.set('redirect_uri', params.redirectUri);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('scope', SCOPES.join(' '));
    u.searchParams.set('access_type', 'offline');
    u.searchParams.set('prompt', 'consent');
    u.searchParams.set('state', params.state);
    u.searchParams.set('code_challenge', params.codeChallenge);
    u.searchParams.set('code_challenge_method', 'S256');
    return u.toString();
  },

  async exchangeOAuthCode(config, { code, redirectUri, codeVerifier }): Promise<OAuthCallbackResult> {
    const body = new URLSearchParams({
      code,
      client_id: config.platforms.googleClientId,
      client_secret: config.platforms.googleClientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    });
    if (codeVerifier) body.set('code_verifier', codeVerifier);

    const tokRes = await safeFetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      platformName: 'Google OAuth',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    if (!tokRes.ok) throw classifyHttpFailure('YouTube OAuth', tokRes);
    const tok = tokRes.json as Record<string, unknown>;
    const accessToken = String(tok.access_token || '');
    const refreshToken = typeof tok.refresh_token === 'string' ? tok.refresh_token : null;
    const expiresIn = Number(tok.expires_in || 3600);

    const chRes = await safeFetch(
      'https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&mine=true',
      {
        platformName: 'YouTube',
        headers: { Authorization: `Bearer ${accessToken}` },
      }
    );
    if (!chRes.ok) throw classifyHttpFailure('YouTube', chRes);
    const items = ((chRes.json as Record<string, unknown>)?.items || []) as Array<Record<string, unknown>>;
    if (items.length === 0) {
      throw new PlatformError({
        kind: 'validation',
        code: 'no_youtube_channel',
        message: 'No YouTube channel found on that Google account.',
        actionableHint: 'Select the Google account or Brand Account that owns your YouTube channel.',
      });
    }

    return {
      accounts: items.map((ch) => {
        const snippet = (ch.snippet || {}) as Record<string, unknown>;
        const thumbs = (snippet.thumbnails || {}) as Record<string, { url?: string }>;
        return {
          accountType: 'channel',
          externalId: String(ch.id),
          handle: String(snippet.customUrl || snippet.title || ch.id),
          displayName: String(snippet.title || 'YouTube Channel'),
          avatarUrl: thumbs.default?.url,
          accessToken,
          refreshToken,
          tokenExpiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
          scopes: String(tok.scope || SCOPES.join(' ')),
          metadata: {
            note: 'Publish Google OAuth Consent Screen to Production so refresh tokens do not expire after 7 days.',
          },
        };
      }),
    };
  },

  validateDraft({ title, caption, media, options }) {
    const errors: string[] = [];
    if (!title.trim()) errors.push('YouTube requires a video title.');
    if (title.trim().length > 100) errors.push('YouTube title must be 100 characters or fewer.');
    if (caption.length > 5000) errors.push('YouTube description must be 5,000 characters or fewer.');
    errors.push(
      ...validateMediaSpecs(media, {
        platformName: 'YouTube',
        maxImages: 0,
        exactVideoCount: 1,
        allowedVideoMimes: ['video/mp4', 'video/quicktime', 'video/webm'],
        maxVideoBytes: 4096 * 1024 * 1024,
      })
    );
    const priv = String(options.privacyStatus || 'public');
    if (!['public', 'unlisted', 'private'].includes(priv)) {
      errors.push('Invalid YouTube privacyStatus.');
    }
    return errors;
  },

  async refreshToken(config: AppConfig, account: DecryptedAccount): Promise<TokenRefreshResult> {
    if (!account.refreshToken) {
      throw new PlatformError({
        kind: 'auth_expired',
        code: 'missing_refresh_token',
        message: 'YouTube refresh token is missing.',
        actionableHint: 'Reconnect YouTube in Accounts to obtain a fresh offline refresh token.',
      });
    }
    const body = new URLSearchParams({
      client_id: config.platforms.googleClientId,
      client_secret: config.platforms.googleClientSecret,
      refresh_token: account.refreshToken,
      grant_type: 'refresh_token',
    });
    const res = await safeFetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      platformName: 'Google OAuth',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    if (!res.ok) {
      throw classifyHttpFailure(
        'YouTube',
        res,
        'If your Google OAuth app is in Testing mode, refresh tokens expire every 7 days. Reconnect or publish the consent screen to Production.'
      );
    }
    const tok = res.json as Record<string, unknown>;
    return {
      accessToken: String(tok.access_token),
      refreshToken: typeof tok.refresh_token === 'string' ? tok.refresh_token : account.refreshToken,
      expiresAt: new Date(Date.now() + Number(tok.expires_in || 3600) * 1000).toISOString(),
    };
  },

  async publish(_config: AppConfig, account: DecryptedAccount, input: PublishInput): Promise<PublishResult> {
    const vidIdx = input.media.findIndex((m) => m.kind === 'video');
    if (vidIdx === -1) {
      throw new PlatformError({
        kind: 'validation',
        code: 'missing_video',
        message: 'YouTube requires a video attachment.',
        actionableHint: 'Attach an MP4, MOV, or WebM video file before publishing.',
      });
    }
    const video = input.media[vidIdx];
    const videoPath = input.mediaFilePaths[vidIdx];
    const isShort = Boolean(input.options.isShort);
    const titleBase = (input.title || input.caption.slice(0, 80)).trim();
    const title = isShort && !titleBase.toLowerCase().includes('#shorts') && titleBase.length <= 92
      ? `${titleBase} #Shorts`
      : titleBase.slice(0, 100);
    const description = composeCaptionWithHashtags(
      input.link ? `${input.caption}\n\n${input.link}`.trim() : input.caption,
      isShort ? [...input.hashtags, 'Shorts'] : input.hashtags
    ).slice(0, 5000);
    const tags = Array.isArray(input.options.tags)
      ? input.options.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 30)
      : input.hashtags.map((h) => h.replace(/^#/, ''));
    const privacyStatus = ['public', 'unlisted', 'private'].includes(String(input.options.privacyStatus))
      ? String(input.options.privacyStatus)
      : 'public';
    const categoryId = String(input.options.categoryId || '22');
    const madeForKids = Boolean(input.options.madeForKids);

    const resume = (input.options._resume as Record<string, unknown> | undefined) || {};
    let uploadUrl = typeof resume.ytUploadUrl === 'string' ? resume.ytUploadUrl : '';

    if (!uploadUrl) {
      const initRes = await safeFetch(
        'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
        {
          method: 'POST',
          platformName: 'YouTube Upload Init',
          headers: {
            Authorization: `Bearer ${account.accessToken}`,
            'Content-Type': 'application/json; charset=UTF-8',
            'X-Upload-Content-Length': String(video.size_bytes),
            'X-Upload-Content-Type': video.mime_type,
          },
          body: JSON.stringify({
            snippet: { title, description, tags, categoryId },
            status: {
              privacyStatus,
              selfDeclaredMadeForKids: madeForKids,
            },
          }),
        }
      );
      if (!initRes.ok) throw classifyHttpFailure('YouTube', initRes);
      uploadUrl = initRes.headers.get('location') || '';
      if (!uploadUrl) {
        throw new PlatformError({
          kind: 'transient',
          code: 'missing_upload_location',
          message: 'YouTube did not return a resumable upload session URL.',
          actionableHint: 'Retry shortly; if persistent check Google Cloud API quota.',
        });
      }
      input.saveResumeState({ ytUploadUrl: uploadUrl });
    }

    // Stream video straight from disk so large YouTube uploads never blow the 512 MB RAM cap!
    input.markFinalPublishStarted();
    const putRes = await safeFetch(uploadUrl, {
      method: 'PUT',
      platformName: 'YouTube Video Upload',
      headers: {
        Authorization: `Bearer ${account.accessToken}`,
        'Content-Type': video.mime_type,
        'Content-Length': String(video.size_bytes),
      },
      body: Readable.toWeb(fs.createReadStream(videoPath)) as unknown as BodyInit,
      duplex: 'half',
      timeoutMs: 600_000,
    });
    if (!putRes.ok) {
      if (putRes.status === 404 || putRes.status === 410) {
        // Resumable URI expired; clear so next attempt initiates cleanly.
        input.saveResumeState({ ytUploadUrl: '' });
      }
      throw classifyHttpFailure('YouTube', putRes);
    }

    const uploaded = putRes.json as Record<string, unknown>;
    const videoId = String(uploaded.id || '');

    // Optional custom thumbnail
    if (typeof input.options.thumbnailMediaId === 'string' && input.options.thumbnailMediaId) {
      const thumb = input.getMediaById(input.options.thumbnailMediaId);
      if (thumb && thumb.asset.kind === 'image') {
        try {
          const thumbBuf = fs.readFileSync(thumb.filePath);
          await safeFetch(
            `https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(videoId)}`,
            {
              method: 'POST',
              platformName: 'YouTube Thumbnail',
              headers: {
                Authorization: `Bearer ${account.accessToken}`,
                'Content-Type': thumb.asset.mime_type,
              },
              body: thumbBuf,
            }
          );
        } catch {
          // Non-fatal: video is already live on YouTube
        }
      }
    }

    return {
      remotePostId: videoId,
      remotePostUrl: isShort
        ? `https://www.youtube.com/shorts/${videoId}`
        : `https://www.youtube.com/watch?v=${videoId}`,
      meta: { isShort, privacyStatus },
    };
  },

  async fetchAnalytics(_config: AppConfig, account: DecryptedAccount): Promise<AnalyticsItem[]> {
    const today = new Date().toISOString().slice(0, 10);
    const items: AnalyticsItem[] = [];

    const chRes = await safeFetch(
      `https://www.googleapis.com/youtube/v3/channels?part=statistics,contentDetails&id=${encodeURIComponent(account.externalId)}`,
      { platformName: 'YouTube', headers: { Authorization: `Bearer ${account.accessToken}` } }
    );
    if (!chRes.ok) throw classifyHttpFailure('YouTube', chRes);
    const ch = (((chRes.json as Record<string, unknown>)?.items || []) as Array<Record<string, unknown>>)[0];
    if (!ch) return items;

    const stats = (ch.statistics || {}) as Record<string, unknown>;
    const followers = Number(stats.subscriberCount ?? 0);
    items.push({
      remotePostId: '__account__',
      metricDate: today,
      publishedAtUtc: null,
      impressions: 0,
      reach: 0,
      views: Number(stats.viewCount ?? 0),
      likes: 0,
      comments: 0,
      shares: 0,
      saves: 0,
      clicks: 0,
      followers,
    });

    const uploadsPlaylistId = String(
      (((ch.contentDetails as Record<string, unknown>)?.relatedPlaylists as Record<string, unknown>)?.uploads) || ''
    );
    if (!uploadsPlaylistId) return items;

    const plRes = await safeFetch(
      `https://www.googleapis.com/youtube/v3/playlistItems?part=contentDetails&playlistId=${encodeURIComponent(uploadsPlaylistId)}&maxResults=25`,
      { platformName: 'YouTube', headers: { Authorization: `Bearer ${account.accessToken}` } }
    );
    if (!plRes.ok) return items;
    const plItems = ((plRes.json as Record<string, unknown>)?.items || []) as Array<Record<string, unknown>>;
    const videoIds = plItems
      .map((i) => String(((i.contentDetails as Record<string, unknown>)?.videoId) || ''))
      .filter(Boolean);
    if (videoIds.length === 0) return items;

    const vidsRes = await safeFetch(
      `https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics&id=${encodeURIComponent(videoIds.join(','))}`,
      { platformName: 'YouTube', headers: { Authorization: `Bearer ${account.accessToken}` } }
    );
    if (!vidsRes.ok) return items;
    const vids = ((vidsRes.json as Record<string, unknown>)?.items || []) as Array<Record<string, unknown>>;
    for (const v of vids) {
      const snip = (v.snippet || {}) as Record<string, unknown>;
      const vs = (v.statistics || {}) as Record<string, unknown>;
      items.push({
        remotePostId: String(v.id),
        metricDate: today,
        publishedAtUtc: typeof snip.publishedAt === 'string' ? snip.publishedAt : null,
        impressions: 0,
        reach: 0,
        views: Number(vs.viewCount ?? 0),
        likes: Number(vs.likeCount ?? 0),
        comments: Number(vs.commentCount ?? 0),
        shares: 0,
        saves: Number(vs.favoriteCount ?? 0),
        clicks: 0,
        followers,
      });
    }
    return items;
  },
};
