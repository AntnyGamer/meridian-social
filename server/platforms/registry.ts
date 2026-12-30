import { blueskyAdapter } from './bluesky.js';
import { youtubeAdapter } from './youtube.js';
import { facebookAdapter } from './facebook.js';
import { instagramAdapter } from './instagram.js';
import { threadsAdapter } from './threads.js';
import { linkedinAdapter } from './linkedin.js';
import { xAdapter } from './x.js';
import { redditAdapter } from './reddit.js';
import { tiktokAdapter } from './tiktok.js';
import { pinterestAdapter } from './pinterest.js';
import type { PlatformAdapter, PlatformId } from './types.js';

export const PLATFORM_ADAPTERS: Record<PlatformId, PlatformAdapter> = {
  bluesky: blueskyAdapter,
  youtube: youtubeAdapter,
  facebook: facebookAdapter,
  instagram: instagramAdapter,
  threads: threadsAdapter,
  linkedin: linkedinAdapter,
  x: xAdapter,
  reddit: redditAdapter,
  tiktok: tiktokAdapter,
  pinterest: pinterestAdapter,
};

export const ALL_PLATFORM_IDS: PlatformId[] = Object.keys(PLATFORM_ADAPTERS) as PlatformId[];

export function getAdapter(platform: string): PlatformAdapter | null {
  return (PLATFORM_ADAPTERS as Record<string, PlatformAdapter>)[platform] ?? null;
}
