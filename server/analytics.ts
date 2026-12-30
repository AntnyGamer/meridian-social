import type { Db } from './db.js';
import { utcToLocalParts } from './timezone.js';

export interface BestTimeCell {
  weekday: number; // 0=Sun..6=Sat
  hour: number; // 0..23
  score: number; // 0..100 normalized
  avgEngagement: number;
  sampleCount: number;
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
    platform: string;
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
    platform: string;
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
    heatmap: BestTimeCell[];
  };
}

const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function formatHourLabel(weekday: number, hour: number): string {
  const period = hour >= 12 ? 'PM' : 'AM';
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${WEEKDAY_NAMES[weekday]} ${h12}:00 ${period}`;
}

/**
 * Generates baseline engagement heuristics ONLY labeled explicitly as non-data-backed
 * when the workspace has fewer than 5 tracked posts with real analytics.
 */
function buildFallbackHeatmap(): BestTimeCell[] {
  const cells: BestTimeCell[] = [];
  for (let wd = 0; wd < 7; wd++) {
    const isWeekend = wd === 0 || wd === 6;
    for (let h = 0; h < 24; h++) {
      let score = 15;
      if (!isWeekend) {
        if (h >= 8 && h <= 10) score = 72;
        else if (h >= 11 && h <= 13) score = 88;
        else if (h >= 17 && h <= 19) score = 82;
        else if (h >= 14 && h <= 16) score = 60;
        else if (h >= 20 && h <= 21) score = 50;
      } else {
        if (h >= 9 && h <= 12) score = 68;
        else if (h >= 19 && h <= 21) score = 58;
        else if (h >= 13 && h <= 18) score = 45;
      }
      if (wd === 2 || wd === 3 || wd === 4) score = Math.min(100, score + 8);
      cells.push({ weekday: wd, hour: h, score, avgEngagement: 0, sampleCount: 0 });
    }
  }
  return cells;
}

export function computeWorkspaceAnalytics(
  db: Db,
  workspaceId: string,
  rangeDays = 30,
  platformFilter?: string
): AnalyticsSummary {
  const ws = db.get<{ timezone: string }>('SELECT timezone FROM workspaces WHERE id = ?', workspaceId);
  const timezone = ws?.timezone || 'America/New_York';
  const clampedDays = Math.max(7, Math.min(365, Math.floor(rangeDays)));
  const sinceDate = new Date(Date.now() - clampedDays * 86_400_000).toISOString().slice(0, 10);

  const filterSql = platformFilter ? 'AND s.platform = ?' : '';
  const queryParams: string[] = [workspaceId, sinceDate, workspaceId];
  if (platformFilter) queryParams.push(platformFilter);

  // Take the latest snapshot per (account_id, remote_post_id) in range so cumulative metrics aren't double-counted.
  const rows = db.all<{
    platform: string;
    remote_post_id: string;
    metric_date: string;
    published_at_utc: string | null;
    impressions: number;
    reach: number;
    likes: number;
    comments: number;
    shares: number;
    saves: number;
    clicks: number;
    views: number;
    followers: number | null;
    remote_post_url: string | null;
    preview: string | null;
  }>(
    `SELECT s.platform, s.remote_post_id, s.metric_date, s.published_at_utc,
            s.impressions, s.reach, s.likes, s.comments, s.shares, s.saves, s.clicks, s.views, s.followers,
            t.remote_post_url,
            COALESCE(t.caption_override, p.base_content, p.title, '') AS preview
     FROM analytics_snapshots s
     INNER JOIN (
       SELECT account_id, remote_post_id, MAX(metric_date) AS max_date
       FROM analytics_snapshots
       WHERE workspace_id = ? AND metric_date >= ?
       GROUP BY account_id, remote_post_id
     ) latest
       ON s.account_id = latest.account_id
      AND s.remote_post_id = latest.remote_post_id
      AND s.metric_date = latest.max_date
     LEFT JOIN post_targets t ON t.id = s.post_target_id
     LEFT JOIN posts p ON p.id = t.post_id
     WHERE s.workspace_id = ? ${filterSql}
     ORDER BY s.metric_date DESC`,
    ...queryParams
  );

  const totals = {
    impressions: 0,
    reach: 0,
    views: 0,
    likes: 0,
    comments: 0,
    shares: 0,
    saves: 0,
    clicks: 0,
    engagementTotal: 0,
    postsTracked: 0,
  };

  const platMap = new Map<
    string,
    {
      platform: string;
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
    }
  >();

  const dateMap = new Map<string, { date: string; impressions: number; views: number; engagement: number }>();
  const postItems: AnalyticsSummary['topPosts'] = [];
  const slotBuckets = new Map<string, { weekday: number; hour: number; weightedEng: number; weight: number; count: number }>();
  const nowMs = Date.now();

  for (const r of rows) {
    // Account-level summary rows use remote_post_id='__account__'
    const isAccountSummary = r.remote_post_id === '__account__';
    const eng = r.likes + r.comments * 2 + r.shares * 2 + r.saves * 2 + r.clicks;

    const pEntry = platMap.get(r.platform) ?? {
      platform: r.platform,
      impressions: 0,
      views: 0,
      likes: 0,
      comments: 0,
      shares: 0,
      saves: 0,
      clicks: 0,
      engagement: 0,
      postsTracked: 0,
      latestFollowers: null,
    };
    if (r.followers !== null && pEntry.latestFollowers === null) {
      pEntry.latestFollowers = r.followers;
    }

    if (!isAccountSummary) {
      totals.impressions += r.impressions;
      totals.reach += r.reach;
      totals.views += r.views;
      totals.likes += r.likes;
      totals.comments += r.comments;
      totals.shares += r.shares;
      totals.saves += r.saves;
      totals.clicks += r.clicks;
      totals.engagementTotal += eng;
      totals.postsTracked += 1;

      pEntry.impressions += r.impressions;
      pEntry.views += r.views;
      pEntry.likes += r.likes;
      pEntry.comments += r.comments;
      pEntry.shares += r.shares;
      pEntry.saves += r.saves;
      pEntry.clicks += r.clicks;
      pEntry.engagement += eng;
      pEntry.postsTracked += 1;

      let dKey = r.metric_date.slice(0, 10);
      if (r.published_at_utc) {
        const pub = new Date(r.published_at_utc);
        if (!Number.isNaN(pub.getTime())) {
          const lp = utcToLocalParts(pub, timezone);
          dKey = `${lp.year}-${String(lp.month).padStart(2, '0')}-${String(lp.day).padStart(2, '0')}`;
        }
      }
      const dEntry = dateMap.get(dKey) ?? { date: dKey, impressions: 0, views: 0, engagement: 0 };
      dEntry.impressions += r.impressions;
      dEntry.views += r.views;
      dEntry.engagement += eng;
      dateMap.set(dKey, dEntry);

      postItems.push({
        remotePostId: r.remote_post_id,
        platform: r.platform,
        publishedAtUtc: r.published_at_utc,
        impressions: r.impressions,
        views: r.views,
        likes: r.likes,
        comments: r.comments,
        shares: r.shares,
        saves: r.saves,
        clicks: r.clicks,
        engagement: eng,
        remotePostUrl: r.remote_post_url,
        preview: (r.preview || '').slice(0, 160),
      });

      if (r.published_at_utc) {
        const pubDate = new Date(r.published_at_utc);
        if (!Number.isNaN(pubDate.getTime())) {
          const lp = utcToLocalParts(pubDate, timezone);
          // Recency decay: newer posts carry slightly more weight (half-life ~60 days)
          const ageDays = Math.max(0, (nowMs - pubDate.getTime()) / 86_400_000);
          const weight = Math.exp(-ageDays / 86);
          const bKey = `${lp.weekday}:${lp.hour}`;
          const b = slotBuckets.get(bKey) ?? { weekday: lp.weekday, hour: lp.hour, weightedEng: 0, weight: 0, count: 0 };
          b.weightedEng += eng * weight;
          b.weight += weight;
          b.count += 1;
          slotBuckets.set(bKey, b);
        }
      }
    }

    platMap.set(r.platform, pEntry);
  }

  postItems.sort((a, b) => b.engagement - a.engagement || b.views - a.views);

  // Build heatmap
  const realSamples = Array.from(slotBuckets.values()).reduce((sum, b) => sum + b.count, 0);
  const dataBacked = realSamples >= 5;
  let heatmap: BestTimeCell[];
  if (dataBacked) {
    let maxAvg = 0;
    for (const b of slotBuckets.values()) {
      const avg = b.weight > 0 ? b.weightedEng / b.weight : 0;
      if (avg > maxAvg) maxAvg = avg;
    }
    heatmap = [];
    for (let wd = 0; wd < 7; wd++) {
      for (let h = 0; h < 24; h++) {
        const b = slotBuckets.get(`${wd}:${h}`);
        const avg = b && b.weight > 0 ? b.weightedEng / b.weight : 0;
        heatmap.push({
          weekday: wd,
          hour: h,
          score: maxAvg > 0 ? Math.round((avg / maxAvg) * 100) : 0,
          avgEngagement: Math.round(avg * 10) / 10,
          sampleCount: b?.count ?? 0,
        });
      }
    }
  } else {
    heatmap = buildFallbackHeatmap();
  }

  const topSlots = [...heatmap]
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .map((c) => ({
      weekday: c.weekday,
      hour: c.hour,
      label: formatHourLabel(c.weekday, c.hour),
      score: c.score,
    }));

  return {
    rangeDays: clampedDays,
    totals,
    byPlatform: Array.from(platMap.values()).sort((a, b) => b.engagement - a.engagement),
    timeSeries: Array.from(dateMap.values()).sort((a, b) => a.date.localeCompare(b.date)),
    topPosts: postItems.slice(0, 20),
    bestTimes: {
      timezone,
      dataBacked,
      sampleSize: realSamples,
      note: dataBacked
        ? `Calculated from ${realSamples} tracked posts in ${timezone} using recency-weighted engagement.`
        : `Insufficient engagement history (${realSamples}/5 posts needed). Showing general civic/editorial baseline windows until real analytics sync.`,
      topSlots,
      heatmap,
    },
  };
}
