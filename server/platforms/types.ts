import type { AppConfig } from '../config.js';
import type { MediaAssetRecord } from '../media.js';

export type PlatformId =
  | 'bluesky'
  | 'youtube'
  | 'facebook'
  | 'instagram'
  | 'threads'
  | 'linkedin'
  | 'x'
  | 'reddit'
  | 'tiktok'
  | 'pinterest';

export type SupportTier =
  | 'ready_free'        // Works free right away (app password or instant self-serve OAuth)
  | 'dev_mode_free'     // Free for your own/role accounts in Development Mode; App Review only for external users
  | 'approval_required' // Free API, but manual platform review/audit required for public production posts
  | 'paid_credits'      // No free tier; requires prepaid pay-per-use credits
  | 'policy_closed';    // Closed to new public API requests; adapter works only with grandfathered/enterprise keys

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
