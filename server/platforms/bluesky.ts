import fs from 'node:fs';
import { Readable } from 'node:stream';
import type { AppConfig } from '../config.js';
import { deterministicRkey } from '../crypto.js';
import { validateExternalHttpsUrl } from '../security.js';
import { classifyHttpFailure, safeFetch } from './http.js';
import {
  appendLinkIfMissing,
  composeCaptionWithHashtags,
  countGraphemes,
  PlatformError,
  type AnalyticsItem,
  type DecryptedAccount,
  type PlatformAdapter,
  type PublishInput,
  type PublishResult,
  type TokenRefreshResult,
} from './types.js';

interface Facet {
  index: { byteStart: number; byteEnd: number };
  features: Array<Record<string, unknown>>;
}

/**
 * Builds AT Protocol rich-text facets using UTF-8 byte offsets (required by Bluesky spec;
 * JS string UTF-16 code unit indices break on emojis and accented characters!).
 */
export function buildBlueskyFacets(text: string): Facet[] {
  const facets: Facet[] = [];
  const encoder = new TextEncoder();

  const byteOffsetOf = (charIndex: number): number =>
    encoder.encode(text.slice(0, charIndex)).byteLength;

  // URLs
  const urlRe = /https?:\/\/[^\s)<>\]"']+/g;
  for (const m of text.matchAll(urlRe)) {
    const raw = m[0].replace(/[.,;:!?]+$/, '');
    const start = m.index ?? 0;
    facets.push({
      index: { byteStart: byteOffsetOf(start), byteEnd: byteOffsetOf(start + raw.length) },
      features: [{ $type: 'app.bsky.richtext.facet#link', uri: raw }],
    });
  }

  // Hashtags
  const tagRe = /(^|\s)#([\p{L}\p{N}_][\p{L}\p{N}_-]{0,63})/gu;
  for (const m of text.matchAll(tagRe)) {
    const prefix = m[1];
    const tag = m[2];
    const start = (m.index ?? 0) + prefix.length;
    const end = start + 1 + tag.length;
    facets.push({
      index: { byteStart: byteOffsetOf(start), byteEnd: byteOffsetOf(end) },
      features: [{ $type: 'app.bsky.richtext.facet#tag', tag }],
    });
  }

  return facets;
}

export async function createBlueskySession(
  pdsUrl: string,
  identifier: string,
  appPassword: string
): Promise<{
  did: string;
  handle: string;
  accessJwt: string;
  refreshJwt: string;
  pdsUrl: string;
  displayName: string;
  avatarUrl?: string;
}> {
  const cleanPds = validateExternalHttpsUrl(pdsUrl).toString().replace(/\/+$/, '');
  const res = await safeFetch(`${cleanPds}/xrpc/com.atproto.server.createSession`, {
    method: 'POST',
    redirect: 'manual',
    platformName: 'Bluesky',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: identifier.trim(), password: appPassword.trim() }),
  });
  if (!res.ok) {
    throw classifyHttpFailure(
      'Bluesky',
      res,
      'Create an App Password in Bluesky Settings > Privacy and Security > App Passwords and verify your handle.'
    );
  }
  const data = res.json as Record<string, unknown>;
  const did = String(data.did || '');
  const handle = String(data.handle || identifier);
  const accessJwt = String(data.accessJwt || '');
  const refreshJwt = String(data.refreshJwt || '');

  let displayName = handle;
  let avatarUrl: string | undefined;
  try {
    const profRes = await safeFetch(
      `${cleanPds}/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(did)}`,
      {
        platformName: 'Bluesky',
        headers: { Authorization: `Bearer ${accessJwt}` },
      }
    );
    if (profRes.ok && profRes.json && typeof profRes.json === 'object') {
      const p = profRes.json as Record<string, unknown>;
      if (typeof p.displayName === 'string' && p.displayName.trim()) displayName = p.displayName.trim();
      if (typeof p.avatar === 'string') avatarUrl = p.avatar;
    }
  } catch {
    // Non-fatal profile enrichment
  }

  return { did, handle, accessJwt, refreshJwt, pdsUrl: cleanPds, displayName, avatarUrl };
}

function getPds(config: AppConfig, account: DecryptedAccount): string {
  const metaPds = typeof account.metadata.pdsUrl === 'string' ? account.metadata.pdsUrl : '';
  return (metaPds || config.platforms.blueskyPdsDefault).replace(/\/+$/, '');
}

export const blueskyAdapter: PlatformAdapter = {
  capabilities: {
    id: 'bluesky',
    name: 'Bluesky',
    supportTier: 'ready_free',
    tierLabel: 'Free · Ready Immediately',
    authMode: 'app_password',
    maxTextLength: 300,
    maxImages: 10,
    maxVideoSizeMb: 300,
    supportsTextOnly: true,
    supportsImages: true,
    supportsCarousel: true,
    supportsVideo: true,
    supportsLink: true,
    supportsTitle: false,
    supportsAnalytics: true,
    supportsTokenRefresh: true,
    tokenLifespanNote: 'Short-lived JWT refreshed automatically using encrypted refresh JWT.',
    apiCostNote: '$0 — Open AT Protocol, no paid tier.',
    approvalNote: 'No developer app or review required. Use a Bluesky App Password.',
    rateLimitNote: '5,000 points/hr (create = 3 pts), 35,000 points/day.',
    verificationStatus: 'mock_tested',
  },

  isConfigured: () => true,
  missingConfigKeys: () => [],

  validateDraft({ caption, link, media }) {
    const errors: string[] = [];
    const text = appendLinkIfMissing(caption, link);
    if (!text.trim() && media.length === 0) {
      errors.push('Bluesky requires text or media.');
    }
    if (media.some((m) => m.kind === 'document')) {
      errors.push('Bluesky does not support PDF documents.');
    }
    if (countGraphemes(text) > 300) {
      errors.push(`Bluesky posts are limited to 300 graphemes (currently ${countGraphemes(text)}).`);
    }
    const videos = media.filter((m) => m.kind === 'video');
    const images = media.filter((m) => m.kind === 'image');
    if (videos.length > 0 && images.length > 0) {
      errors.push('Bluesky does not allow mixing images and video in the same post.');
    }
    if (videos.length > 1) {
      errors.push('Bluesky supports at most 1 video per post.');
    }
    if (images.length > 10) {
      errors.push('Bluesky supports up to 10 images per post.');
    }
    for (const img of images) {
      if (img.size_bytes > 2 * 1024 * 1024) {
        errors.push(`Image "${img.filename_orig}" exceeds Bluesky's 2 MB per-image blob limit.`);
      }
    }
    for (const vid of videos) {
      if (vid.size_bytes > 300 * 1024 * 1024) {
        errors.push(`Video "${vid.filename_orig}" exceeds Bluesky's 300 MB video limit.`);
      }
    }
    return errors;
  },

  async refreshToken(config: AppConfig, account: DecryptedAccount): Promise<TokenRefreshResult> {
    if (!account.refreshToken) {
      throw new PlatformError({
        kind: 'auth_expired',
        code: 'missing_refresh_jwt',
        message: 'Bluesky refresh token is missing.',
        actionableHint: 'Reconnect Bluesky with a fresh App Password.',
      });
    }
    const pds = getPds(config, account);
    const res = await safeFetch(`${pds}/xrpc/com.atproto.server.refreshSession`, {
      method: 'POST',
      platformName: 'Bluesky',
      headers: { Authorization: `Bearer ${account.refreshToken}` },
    });
    if (!res.ok) throw classifyHttpFailure('Bluesky', res);
    const data = res.json as Record<string, unknown>;
    return {
      accessToken: String(data.accessJwt),
      refreshToken: String(data.refreshJwt || account.refreshToken),
      expiresAt: new Date(Date.now() + 90 * 60_000).toISOString(),
    };
  },

  async publish(config: AppConfig, account: DecryptedAccount, input: PublishInput): Promise<PublishResult> {
    const pds = getPds(config, account);
    let text = composeCaptionWithHashtags(input.caption, input.hashtags);
    text = appendLinkIfMissing(text, input.link);

    const images = input.media.filter((m) => m.kind === 'image');
    const videos = input.media.filter((m) => m.kind === 'video');
    let embed: Record<string, unknown> | undefined;

    if (images.length > 0) {
      const uploadedImages: Array<Record<string, unknown>> = [];
      for (let i = 0; i < images.length; i++) {
        const asset = images[i];
        const fileBuf = fs.readFileSync(input.mediaFilePaths[input.media.indexOf(asset)]);
        const uploadRes = await safeFetch(`${pds}/xrpc/com.atproto.repo.uploadBlob`, {
          method: 'POST',
          platformName: 'Bluesky',
          headers: {
            Authorization: `Bearer ${account.accessToken}`,
            'Content-Type': asset.mime_type,
          },
          body: fileBuf,
          timeoutMs: 60_000,
        });
        if (!uploadRes.ok) throw classifyHttpFailure('Bluesky', uploadRes);
        const blobObj = (uploadRes.json as Record<string, unknown>)?.blob;
        const item: Record<string, unknown> = {
          image: blobObj,
          alt: (asset.alt_text || input.title || '').slice(0, 2000),
        };
        if (asset.width && asset.height) {
          item.aspectRatio = { width: asset.width, height: asset.height };
        }
        uploadedImages.push(item);
      }
      embed = { $type: 'app.bsky.embed.images', images: uploadedImages };
    } else if (videos.length === 1) {
      const vid = videos[0];
      const vidPath = input.mediaFilePaths[input.media.indexOf(vid)];
      // Step 1: Request service auth token for video.bsky.app
      const svcAuthRes = await safeFetch(
        `${pds}/xrpc/com.atproto.server.getServiceAuth?aud=did%3Aweb%3Avideo.bsky.app&lxm=com.atproto.repo.uploadBlob&exp=${Math.floor(Date.now() / 1000) + 1800}`,
        {
          platformName: 'Bluesky',
          headers: { Authorization: `Bearer ${account.accessToken}` },
        }
      );
      if (!svcAuthRes.ok) throw classifyHttpFailure('Bluesky', svcAuthRes);
      const serviceToken = String((svcAuthRes.json as Record<string, unknown>).token || '');

      const resume = (input.options._resume as Record<string, unknown> | undefined) || {};
      let jobId = typeof resume.bskyVideoJobId === 'string' ? resume.bskyVideoJobId : '';

      if (!jobId) {
        const upRes = await safeFetch(
          `https://video.bsky.app/xrpc/app.bsky.video.uploadVideo?did=${encodeURIComponent(account.externalId)}&name=${encodeURIComponent(vid.filename_orig)}`,
          {
            method: 'POST',
            platformName: 'Bluesky Video',
            headers: {
              Authorization: `Bearer ${serviceToken}`,
              'Content-Type': vid.mime_type,
              'Content-Length': String(vid.size_bytes),
            },
            body: Readable.toWeb(fs.createReadStream(vidPath)) as unknown as BodyInit,
            duplex: 'half',
            timeoutMs: 300_000,
          }
        );
        if (!upRes.ok) throw classifyHttpFailure('Bluesky Video', upRes);
        const upJson = upRes.json as Record<string, unknown>;
        const jobStatus = (upJson.jobStatus as Record<string, unknown> | undefined) || upJson;
        jobId = String(jobStatus.jobId || '');
        if (jobId) input.saveResumeState({ bskyVideoJobId: jobId });
      }

      // Poll video processing job (bounded to ~2 min)
      let videoBlob: unknown = null;
      for (let poll = 0; poll < 24; poll++) {
        const stRes = await safeFetch(
          `https://video.bsky.app/xrpc/app.bsky.video.getJobStatus?jobId=${encodeURIComponent(jobId)}`,
          {
            platformName: 'Bluesky Video',
            headers: { Authorization: `Bearer ${serviceToken}` },
          }
        );
        if (!stRes.ok) throw classifyHttpFailure('Bluesky Video', stRes);
        const js = ((stRes.json as Record<string, unknown>)?.jobStatus || {}) as Record<string, unknown>;
        if (js.state === 'JOB_STATE_COMPLETED' && js.blob) {
          videoBlob = js.blob;
          break;
        }
        if (js.state === 'JOB_STATE_FAILED') {
          input.saveResumeState({ bskyVideoJobId: '' });
          throw new PlatformError({
            kind: 'validation',
            code: 'bsky_video_failed',
            message: `Bluesky video processing failed: ${String(js.error || js.message || 'unknown error')}`,
            actionableHint: 'Verify the video is H.264/AAC MP4 under 300 MB and 10 minutes, and your Bluesky email is verified.',
          });
        }
        await new Promise((r) => setTimeout(r, 2500));
      }

      if (!videoBlob) {
        throw new PlatformError({
          kind: 'transient',
          code: 'bsky_video_pending',
          message: 'Bluesky video is still transcoding.',
          actionableHint: 'The scheduler saved the job ID and will resume automatically on the next retry.',
        });
      }

      embed = {
        $type: 'app.bsky.embed.video',
        video: videoBlob,
        alt: (vid.alt_text || input.title || '').slice(0, 2000),
      };
    }

    // Use deterministic rkey so even a crash after POST cannot create a duplicate record!
    const rkey = deterministicRkey(input.idempotencyKey);
    const record: Record<string, unknown> = {
      $type: 'app.bsky.feed.post',
      text,
      facets: buildBlueskyFacets(text),
      createdAt: new Date().toISOString(),
    };
    if (embed) record.embed = embed;

    input.markFinalPublishStarted();
    const createRes = await safeFetch(`${pds}/xrpc/com.atproto.repo.putRecord`, {
      method: 'POST',
      platformName: 'Bluesky',
      headers: {
        Authorization: `Bearer ${account.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        repo: account.externalId,
        collection: 'app.bsky.feed.post',
        rkey,
        record,
      }),
    });

    if (!createRes.ok) {
      throw classifyHttpFailure('Bluesky', createRes);
    }

    const out = createRes.json as Record<string, unknown>;
    const uri = String(out.uri || `at://${account.externalId}/app.bsky.feed.post/${rkey}`);
    const handle = account.handle || account.externalId;
    return {
      remotePostId: uri,
      remotePostUrl: `https://bsky.app/profile/${encodeURIComponent(handle)}/post/${rkey}`,
      meta: { cid: out.cid, rkey },
    };
  },

  async fetchAnalytics(config: AppConfig, account: DecryptedAccount): Promise<AnalyticsItem[]> {
    const pds = getPds(config, account);
    const today = new Date().toISOString().slice(0, 10);
    const items: AnalyticsItem[] = [];

    const profRes = await safeFetch(
      `${pds}/xrpc/app.bsky.actor.getProfile?actor=${encodeURIComponent(account.externalId)}`,
      { platformName: 'Bluesky', headers: { Authorization: `Bearer ${account.accessToken}` } }
    );
    let followers: number | null = null;
    if (profRes.ok && profRes.json && typeof profRes.json === 'object') {
      const f = (profRes.json as Record<string, unknown>).followersCount;
      if (typeof f === 'number') followers = f;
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

    const feedRes = await safeFetch(
      `${pds}/xrpc/app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(account.externalId)}&limit=50&filter=posts_no_replies`,
      { platformName: 'Bluesky', headers: { Authorization: `Bearer ${account.accessToken}` } }
    );
    if (!feedRes.ok) throw classifyHttpFailure('Bluesky', feedRes);
    const feed = ((feedRes.json as Record<string, unknown>)?.feed || []) as Array<Record<string, unknown>>;
    for (const entry of feed) {
      const post = entry.post as Record<string, unknown> | undefined;
      if (!post || typeof post.uri !== 'string') continue;
      const rec = (post.record || {}) as Record<string, unknown>;
      items.push({
        remotePostId: post.uri,
        metricDate: today,
        publishedAtUtc: typeof rec.createdAt === 'string' ? rec.createdAt : null,
        impressions: 0,
        reach: 0,
        views: 0,
        likes: Number(post.likeCount || 0),
        comments: Number(post.replyCount || 0),
        shares: Number(post.repostCount || 0) + Number(post.quoteCount || 0),
        saves: Number(post.bookmarkCount || 0),
        clicks: 0,
        followers,
      });
    }
    return items;
  },
};
