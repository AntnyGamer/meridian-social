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
  | 'ready_free'
  | 'dev_mode_free'
  | 'approval_required'
  | 'paid_credits'
  | 'policy_closed';

export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
  role: 'admin' | 'editor';
}

export interface Workspace {
  id: string;
  slug: string;
  name: string;
  description: string;
  accentColor: string;
  timezone: string;
  xMonthlyBudgetCents: number;
  xSpentThisMonthMillicents: number;
  currentMonthKey: string;
  createdAt: string;
}

export interface PlatformInfo {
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
  configured: boolean;
  missingConfigKeys: string[];
  pinterestEnv?: 'sandbox' | 'production';
  tiktokAudited?: boolean;
  linkedinOrgEnabled?: boolean;
  xCostStandardCents?: number;
  xCostUrlCents?: number;
}

export interface SocialAccount {
  id: string;
  workspaceId: string;
  platform: PlatformId;
  accountType: string;
  externalId: string;
  handle: string;
  displayName: string;
  avatarUrl: string | null;
  tokenExpiresAt: string | null;
  tokenDaysLeft: number | null;
  tokenLastRefreshedAt: string | null;
  hasRefreshToken: boolean;
  scopes: string;
  metadata: Record<string, unknown>;
  status: string;
  lastError: string | null;
  lastSyncedAt: string | null;
  createdAt: string;
}

export interface MediaAsset {
  id: string;
  workspaceId: string;
  filename: string;
  mimeType: string;
  kind: 'image' | 'video' | 'document';
  sizeBytes: number;
  sha256: string;
  width: number | null;
  height: number | null;
  durationSec: number | null;
  altText: string;
  tags: string[];
  url: string;
  createdAt: string;
}

export interface PostTarget {
  id?: string;
  postId?: string;
  accountId: string | null;
  accountName?: string | null;
  accountHandle?: string | null;
  accountStatus?: string | null;
  platform: PlatformId;
  accountType: string;
  captionOverride?: string | null;
  titleOverride?: string | null;
  hashtagsOverride?: string[] | null;
  linkOverride?: string | null;
  mediaIdsOverride?: string[] | null;
  platformOptions: Record<string, unknown>;
  status?: string;
  scheduledAtUtc?: string | null;
  attempts?: number;
  maxAttempts?: number;
  nextRetryAtUtc?: string | null;
  remotePostId?: string | null;
  remotePostUrl?: string | null;
  estimatedCostMillicents?: number;
  lastErrorCode?: string | null;
  lastErrorMessage?: string | null;
  lastErrorAction?: string | null;
  publishedAtUtc?: string | null;
}

export interface PostRecord {
  id: string;
  workspaceId: string;
  title: string;
  baseContent: string;
  baseLink: string;
  hashtags: string[];
  mediaIds: string[];
  status: string;
  scheduledAtUtc: string | null;
  scheduledTimezone: string;
  scheduledLocalIso: string | null;
  recurrenceRuleId: string | null;
  templateId: string | null;
  createdAt: string;
  updatedAt: string;
  targets: PostTarget[];
}

export interface PostTemplate {
  id: string;
  workspaceId: string;
  name: string;
  description: string;
  baseTitle: string;
  baseContent: string;
  baseLink: string;
  hashtags: string[];
  mediaIds: string[];
  platformOverrides: Record<string, unknown>;
  targetPlatforms: PlatformId[];
  updatedAt: string;
}

export interface RecurrenceRule {
  id: string;
  workspaceId: string;
  name: string;
  frequency: 'daily' | 'weekly' | 'monthly' | 'custom_days';
  intervalVal: number;
  weekdays: number[];
  dayOfMonth: number | null;
  timeOfDay: string;
  timezone: string;
  startsOn: string;
  endsOn: string | null;
  maxOccurrences: number | null;
  generatedCount: number;
  active: boolean;
  lastGeneratedFor: string | null;
}

export interface AnalyticsSummary {
  rangeDays: number;
  totals: {
    impressions: number;
    reach: number;
    views: number;
    likes: number;
    comments: number;
    shares: number;
    saves: number;
    clicks: number;
    engagementTotal: number;
    postsTracked: number;
  };
  byPlatform: Array<{
    platform: PlatformId;
    impressions: number;
    views: number;
    likes: number;
    comments: number;
    shares: number;
    saves: number;
    clicks: number;
    engagement: number;
    postsTracked: number;
    latestFollowers: number | null;
  }>;
  timeSeries: Array<{
    date: string;
    impressions: number;
    views: number;
    engagement: number;
  }>;
  topPosts: Array<{
    remotePostId: string;
    platform: PlatformId;
    publishedAtUtc: string | null;
    impressions: number;
    views: number;
    likes: number;
    comments: number;
    shares: number;
    saves: number;
    clicks: number;
    engagement: number;
    remotePostUrl: string | null;
    preview: string;
  }>;
  bestTimes: {
    timezone: string;
    dataBacked: boolean;
    sampleSize: number;
    note: string;
    topSlots: Array<{ weekday: number; hour: number; label: string; score: number }>;
    heatmap: Array<{ weekday: number; hour: number; score: number; avgEngagement: number; sampleCount: number }>;
  };
}

export interface NotificationItem {
  id: string;
  workspace_id: string | null;
  severity: 'info' | 'warning' | 'error';
  category: string;
  title: string;
  message: string;
  action_url: string | null;
  read_at: string | null;
  created_at: string;
}

export type PageRoute =
  | 'overview'
  | 'calendar'
  | 'posts'
  | 'media'
  | 'analytics'
  | 'accounts'
  | 'activity'
  | 'settings';
