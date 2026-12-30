import type { AppConfig } from '../config.js';
import type { MediaAssetRecord } from '../media.js';

export type PlatformId =
  | 'bluesky'
  | 'youtube'
  | 'facebook'
  | 'instagram'
  | 'threads'
  | 'linkedin'
  | 'tiktok'
  | 'pinterest';

export type SupportTier =
  | 'ready_free'        // Works free right away (app password or instant self-serve OAuth)
  | 'dev_mode_free'     // Free for your own/role accounts in Development Mode; App Review only for external users
  | 'approval_required'; // Free API, but manual platform review/audit required for public production posts

export type PublishErrorKind =
  | 'auth_expired'
  | 'rate_limited'
  | 'transient'
  | 'validation'
  | 'policy_blocked'
  | 'paid_required'
  | 'ambiguous_timeout'; // Request sent; response lost. Do NOT blindly auto-retry non-idempotent POSTs!

export class PlatformError extends Error {
  readonly kind: PublishErrorKind;
  readonly code: string;
  readonly httpStatus?: number;
  readonly retryAfterSec?: number;
  readonly actionableHint: string;

  constructor(params: {
    kind: PublishErrorKind;
    code: string;
    message: string;
    actionableHint: string;
    httpStatus?: number;
    retryAfterSec?: number;
  }) {
    super(params.message);
    this.name = 'PlatformError';
    this.kind = params.kind;
    this.code = params.code;
    this.httpStatus = params.httpStatus;
    this.retryAfterSec = params.retryAfterSec;
    this.actionableHint = params.actionableHint;
  }
}

export interface DecryptedAccount {
  id: string;
  workspaceId: string;
  platform: PlatformId;
  accountType: string;
  externalId: string;
  handle: string;
  displayName: string;
  accessToken: string;
  refreshToken: string | null;
  tokenExpiresAt: string | null;
  metadata: Record<string, unknown>;
}

export interface PublishInput {
  targetId: string;
  idempotencyKey: string;
  title: string;
  caption: string;
  hashtags: string[];
  link: string;
  media: MediaAssetRecord[];
  mediaFilePaths: string[];
  signedMediaUrls: string[]; // Expiring HMAC URLs for pull-based APIs (IG, Threads, Pinterest, TikTok URL mode)
  options: Record<string, unknown>;
  /** Persists intermediate remote IDs (e.g. IG container ID, TikTok publish_id, YT resumable URI) for crash-safe recovery! */
  saveResumeState: (patch: Record<string, unknown>) => void;
  /** Marks that the final non-idempotent publish request is about to be transmitted. */
  markFinalPublishStarted: () => void;
  /** Fetches a thumbnail asset if provided (e.g. YouTube custom thumbnail). */
  getMediaById: (mediaId: string) => { asset: MediaAssetRecord; filePath: string; signedUrl: string } | null;
}

export interface PublishResult {
  remotePostId: string;
  remotePostUrl: string;
  meta?: Record<string, unknown>;
}

export interface TokenRefreshResult {
  accessToken: string;
  refreshToken?: string | null;
  expiresAt: string | null;
}

export interface AnalyticsItem {
  remotePostId: string;
  metricDate: string; // YYYY-MM-DD
  publishedAtUtc: string | null;
  impressions: number;
  reach: number;
  views: number;
  likes: number;
  comments: number;
  shares: number;
  saves: number;
  clicks: number;
  followers: number | null;
  raw?: Record<string, unknown>;
}

export interface RateLimitObservation {
  remaining?: number;
  resetAtUtc?: string;
}

export interface OAuthStartParams {
  state: string;
  redirectUri: string;
  codeChallenge: string;
  accountType: string;
}

export interface OAuthCallbackResult {
  accounts: Array<{
    accountType: string;
    externalId: string;
    handle: string;
    displayName: string;
    avatarUrl?: string;
    accessToken: string;
    refreshToken?: string | null;
    tokenExpiresAt?: string | null;
    scopes?: string;
    status?: 'connected' | 'sandbox';
    metadata?: Record<string, unknown>;
  }>;
}

export interface PlatformCapabilities {
  id: PlatformId;
  name: string;
  supportTier: SupportTier;
  tierLabel: string;
  authMode: 'oauth2' | 'app_password';
  maxTextLength: number;
  maxImages: number;
  maxVideoSizeMb: number;
  supportsTextOnly: boolean;
  supportsImages: boolean;
  supportsCarousel: boolean;
  supportsVideo: boolean;
  supportsLink: boolean;
  supportsTitle: boolean;
  supportsAnalytics: boolean;
  supportsTokenRefresh: boolean;
  tokenLifespanNote: string;
  apiCostNote: string;
  approvalNote: string;
  rateLimitNote: string;
  verificationStatus: 'mock_tested' | 'live_verified';
}

export interface PlatformAdapter {
  readonly capabilities: PlatformCapabilities;
  isConfigured(config: AppConfig): boolean;
  missingConfigKeys(config: AppConfig): string[];
  getAuthorizationUrl?(config: AppConfig, params: OAuthStartParams): string;
  exchangeOAuthCode?(
    config: AppConfig,
    params: { code: string; redirectUri: string; codeVerifier: string | null; accountType: string }
  ): Promise<OAuthCallbackResult>;
  validateDraft?(input: {
    title: string;
    caption: string;
    link: string;
    media: MediaAssetRecord[];
    options: Record<string, unknown>;
    config: AppConfig;
  }): string[];
  estimateCostMillicents?(input: { caption: string; link: string; config: AppConfig }): number;
  publish(config: AppConfig, account: DecryptedAccount, input: PublishInput): Promise<PublishResult>;
  refreshToken?(config: AppConfig, account: DecryptedAccount): Promise<TokenRefreshResult>;
  fetchAnalytics?(config: AppConfig, account: DecryptedAccount): Promise<AnalyticsItem[]>;
}

export function composeCaptionWithHashtags(caption: string, hashtags: string[], maxLen?: number): string {
  const cleanCaption = caption.trim();
  const cleanTags = hashtags
    .map((h) => h.trim())
    .filter(Boolean)
    .map((h) => (h.startsWith('#') ? h : `#${h.replace(/\s+/g, '')}`));
  const missingTags = cleanTags.filter((tag) => !cleanCaption.toLowerCase().includes(tag.toLowerCase()));
  const joined =
    missingTags.length === 0
      ? cleanCaption
      : cleanCaption
        ? `${cleanCaption}\n\n${missingTags.join(' ')}`
        : missingTags.join(' ');
  if (maxLen && joined.length > maxLen) {
    return joined; // Let validation reject cleanly instead of silently chopping user text
  }
  return joined;
}

export function appendLinkIfMissing(text: string, link: string): string {
  const cleanLink = link.trim();
  if (!cleanLink) return text;
  if (text.includes(cleanLink)) return text;
  return text ? `${text}\n\n${cleanLink}` : cleanLink;
}

export function countGraphemes(text: string): number {
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    const seg = new Intl.Segmenter('en', { granularity: 'grapheme' });
    let count = 0;
    for (const _ of seg.segment(text)) count++;
    return count;
  }
  return [...text].length;
}

const MIME_LABELS: Record<string, string> = {
  'image/jpeg': 'JPEG',
  'image/png': 'PNG',
  'image/gif': 'GIF',
  'image/webp': 'WebP',
  'video/mp4': 'MP4',
  'video/quicktime': 'MOV',
  'video/webm': 'WebM',
  'application/pdf': 'PDF',
};

function labelMime(mime: string): string {
  return MIME_LABELS[mime] || mime;
}

function formatList(mimes: string[]): string {
  const labels = mimes.map(labelMime);
  return labels.length <= 1 ? labels[0] || '' : `${labels.slice(0, -1).join(', ')} or ${labels[labels.length - 1]}`;
}

export interface MediaValidationRules {
  platformName: string;
  allowedImageMimes?: string[];
  maxImageBytes?: number;
  minImageWidth?: number;
  minImageHeight?: number;
  maxImageDim?: number;
  maxImagePixels?: number;
  minImageAspect?: number;
  maxImageAspect?: number;
  allowedVideoMimes?: string[];
  maxVideoBytes?: number;
  maxDocBytes?: number;
  allowPdf?: boolean;
  maxImages?: number;
  maxVideos?: number;
  maxTotalItems?: number;
  allowMixImageVideo?: boolean;
  exactVideoCount?: number;
}

export function validateMediaSpecs(media: MediaAssetRecord[], rules: MediaValidationRules): string[] {
  const errors: string[] = [];
  const images = media.filter((m) => m.kind === 'image');
  const videos = media.filter((m) => m.kind === 'video');
  const docs = media.filter((m) => m.kind === 'document');
  const p = rules.platformName;

  if (!rules.allowPdf && docs.length > 0) {
    errors.push(`${p} does not support PDF documents.`);
  }
  if (rules.allowPdf && docs.length > 1) {
    errors.push(`${p} supports at most 1 PDF document per post.`);
  }
  if (rules.allowPdf && docs.length > 0 && (images.length > 0 || videos.length > 0)) {
    errors.push(`${p} does not allow mixing a PDF with images or video.`);
  }
  if (rules.maxDocBytes) {
    for (const d of docs) {
      if (d.size_bytes > rules.maxDocBytes) {
        errors.push(`"${d.filename_orig}" exceeds ${p}'s ${Math.round(rules.maxDocBytes / 1024 / 1024)} MB PDF limit.`);
      }
    }
  }

  if (rules.exactVideoCount !== undefined && videos.length !== rules.exactVideoCount) {
    errors.push(`${p} requires exactly ${rules.exactVideoCount} video file.`);
  }
  if (rules.maxVideos === 0 && videos.length > 0) {
    errors.push(`${p} does not support video uploads here.`);
  } else if (rules.maxVideos !== undefined && videos.length > rules.maxVideos) {
    errors.push(`${p} supports at most ${rules.maxVideos} video per post.`);
  }
  if (rules.maxImages === 0 && images.length > 0) {
    errors.push(`${p} does not support image attachments.`);
  } else if (rules.maxImages !== undefined && images.length > rules.maxImages) {
    errors.push(`${p} supports up to ${rules.maxImages} image${rules.maxImages === 1 ? '' : 's'} per post.`);
  }
  if (rules.maxTotalItems !== undefined && media.length > rules.maxTotalItems) {
    errors.push(`${p} supports up to ${rules.maxTotalItems} media items per post.`);
  }
  if (rules.allowMixImageVideo === false && images.length > 0 && videos.length > 0) {
    errors.push(`${p} does not allow mixing images and video in the same post.`);
  }

  for (const img of images) {
    if (rules.allowedImageMimes && !rules.allowedImageMimes.includes(img.mime_type)) {
      errors.push(`"${img.filename_orig}" is ${labelMime(img.mime_type)} — ${p} only accepts ${formatList(rules.allowedImageMimes)} images.`);
    }
    if (rules.maxImageBytes && img.size_bytes > rules.maxImageBytes) {
      const mb = Math.round(rules.maxImageBytes / 1024 / 1024);
      errors.push(`"${img.filename_orig}" exceeds ${p}'s ${mb} MB image limit.`);
    }
    if (img.width && img.height) {
      if (rules.minImageWidth && img.width < rules.minImageWidth) {
        errors.push(`"${img.filename_orig}" is ${img.width}px wide — ${p} requires at least ${rules.minImageWidth}px width.`);
      }
      if (rules.minImageHeight && img.height < rules.minImageHeight) {
        errors.push(`"${img.filename_orig}" is ${img.height}px tall — ${p} requires at least ${rules.minImageHeight}px height.`);
      }
      if (rules.maxImageDim && (img.width > rules.maxImageDim || img.height > rules.maxImageDim)) {
        errors.push(`"${img.filename_orig}" (${img.width}×${img.height}) exceeds ${p}'s ${rules.maxImageDim}px max dimension.`);
      }
      if (rules.maxImagePixels && img.width * img.height > rules.maxImagePixels) {
        errors.push(`"${img.filename_orig}" exceeds ${p}'s ${Math.round(rules.maxImagePixels / 1_000_000)} MP image limit.`);
      }
      const ratio = img.width / img.height;
      if (rules.minImageAspect && ratio < rules.minImageAspect - 0.01) {
        errors.push(`"${img.filename_orig}" (${img.width}×${img.height}) is too tall for ${p} (ratio ${ratio.toFixed(2)}:1; minimum ${rules.minImageAspect}:1).`);
      }
      if (rules.maxImageAspect && ratio > rules.maxImageAspect + 0.01) {
        errors.push(`"${img.filename_orig}" (${img.width}×${img.height}) is too wide for ${p} (ratio ${ratio.toFixed(2)}:1; maximum ${rules.maxImageAspect}:1).`);
      }
    }
  }

  for (const vid of videos) {
    if (rules.allowedVideoMimes && !rules.allowedVideoMimes.includes(vid.mime_type)) {
      errors.push(`"${vid.filename_orig}" is ${labelMime(vid.mime_type)} — ${p} only accepts ${formatList(rules.allowedVideoMimes)} videos.`);
    }
    if (rules.maxVideoBytes && vid.size_bytes > rules.maxVideoBytes) {
      const mb = Math.round(rules.maxVideoBytes / 1024 / 1024);
      errors.push(`"${vid.filename_orig}" exceeds ${p}'s ${mb} MB video limit.`);
    }
  }

  return errors;
}
