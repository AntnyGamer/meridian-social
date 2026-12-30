import os from 'node:os';
import fs from 'node:fs';
import type { AppConfig } from './config.js';
import type { Db } from './db.js';
import { decryptSecret, encryptSecret, generateId } from './crypto.js';
import { buildSignedPublicMediaUrl, getMediaFilePath, type MediaAssetRecord } from './media.js';
import { emitNotification, logActivity } from './notify.js';
import { computeOccurrencesInWindow, type RecurrenceFrequency } from './recurrence.js';
import { monthKeyInTimeZone } from './timezone.js';
import { getAdapter } from './platforms/registry.js';
import { PlatformError, type DecryptedAccount, type PlatformId } from './platforms/types.js';
import { redactSecrets } from './security.js';

interface TargetRow {
  id: string;
  post_id: string;
  workspace_id: string;
  account_id: string | null;
  platform: PlatformId;
  account_type: string;
  caption_override: string | null;
  title_override: string | null;
  hashtags_override_json: string | null;
  link_override: string | null;
  media_ids_override_json: string | null;
  platform_options_json: string;
  idempotency_key: string;
  status: string;
  scheduled_at_utc: string | null;
  attempts: number;
  max_attempts: number;
  next_retry_at_utc: string | null;
  lease_owner: string | null;
  lease_expires_at_utc: string | null;
  remote_publish_started_at: string | null;
  remote_post_id: string | null;
}

interface PostRow {
  id: string;
  workspace_id: string;
  title: string;
  base_content: string;
  base_link: string;
  hashtags_json: string;
  media_ids_json: string;
  status: string;
}

interface AccountRow {
  id: string;
  workspace_id: string;
  platform: PlatformId;
  account_type: string;
  external_id: string;
  handle: string;
  display_name: string;
  access_token_enc: string | null;
  refresh_token_enc: string | null;
  token_expires_at: string | null;
  token_last_refreshed_at: string | null;
  metadata_json: string;
  status: string;
}

const LEASE_MS = 5 * 60_000; // 5 minutes per publish attempt (covers large video uploads)

export function computeBackoffDelayMs(attemptNumber: number, retryAfterSec?: number): number {
  if (retryAfterSec !== undefined && retryAfterSec > 0) {
    return Math.min(retryAfterSec * 1000, 6 * 3600_000);
  }
  // Exponential backoff: 30s, 2m, 8m, 32m, 2h (+ up to 20% jitter)
  const base = Math.min(30_000 * Math.pow(4, Math.max(0, attemptNumber - 1)), 6 * 3600_000);
  const jitter = Math.floor(Math.random() * base * 0.2);
  return base + jitter;
}

export function decryptAccountRow(row: AccountRow, config: AppConfig): DecryptedAccount {
  const aad = `${row.id}:${row.platform}`;
  const accessToken = row.access_token_enc ? decryptSecret(row.access_token_enc, config.encryptionKey, aad) : '';
  const refreshToken = row.refresh_token_enc ? decryptSecret(row.refresh_token_enc, config.encryptionKey, aad) : null;
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    platform: row.platform,
    accountType: row.account_type,
    externalId: row.external_id,
    handle: row.handle,
    displayName: row.display_name,
    accessToken,
    refreshToken,
    tokenExpiresAt: row.token_expires_at,
    metadata: JSON.parse(row.metadata_json || '{}'),
  };
}

export function recomputeParentPostStatus(db: Db, postId: string): void {
  const targets = db.all<{ status: string }>('SELECT status FROM post_targets WHERE post_id = ?', postId);
  if (targets.length === 0) return;
  const statuses = targets.map((t) => t.status);
  let nextStatus = 'scheduled';
  if (statuses.every((s) => s === 'draft')) nextStatus = 'draft';
  else if (statuses.every((s) => s === 'published' || s === 'cancelled')) {
    nextStatus = statuses.some((s) => s === 'published') ? 'published' : 'paused';
  } else if (statuses.some((s) => s === 'publishing' || s === 'leased')) {
    nextStatus = 'publishing';
  } else if (statuses.some((s) => s === 'scheduled')) {
    nextStatus = 'scheduled';
  } else if (statuses.some((s) => s === 'published') && statuses.some((s) => ['failed', 'blocked_budget', 'manual_required'].includes(s))) {
    nextStatus = 'partial';
  } else if (statuses.some((s) => s === 'failed' || s === 'blocked_budget')) {
    nextStatus = 'failed';
  } else if (statuses.every((s) => s === 'manual_required' || s === 'cancelled')) {
    nextStatus = 'scheduled';
  }
  db.run('UPDATE posts SET status = ?, updated_at = ? WHERE id = ?', nextStatus, new Date().toISOString(), postId);
}

/**
 * Checks whether the workspace X monthly credit cap permits spending `costMillicents`.
 * Uses atomic check inside the scheduler transaction so concurrent X posts cannot blow past the cap.
 */
function reserveXBudgetIfAllowed(
  db: Db,
  workspaceId: string,
  targetId: string,
  costMillicents: number,
  now: Date
): { allowed: boolean; budgetCents: number; spentMillicents: number } {
  const ws = db.get<{ timezone: string; x_monthly_budget_cents: number; x_spent_month_key: string; x_spent_millicents: number }>(
    'SELECT timezone, x_monthly_budget_cents, x_spent_month_key, x_spent_millicents FROM workspaces WHERE id = ?',
    workspaceId
  );
  if (!ws) return { allowed: false, budgetCents: 0, spentMillicents: 0 };
  const monthKey = monthKeyInTimeZone(now, ws.timezone || 'America/New_York');
  const currentSpent = ws.x_spent_month_key === monthKey ? ws.x_spent_millicents : 0;
  const budgetMillicents = Math.max(0, ws.x_monthly_budget_cents) * 1000;

  if (currentSpent + costMillicents > budgetMillicents) {
    return { allowed: false, budgetCents: ws.x_monthly_budget_cents, spentMillicents: currentSpent };
  }

  db.transaction(() => {
    db.run(
      'UPDATE workspaces SET x_spent_month_key = ?, x_spent_millicents = ?, updated_at = ? WHERE id = ?',
      monthKey,
      currentSpent + costMillicents,
      now.toISOString(),
      workspaceId
    );
    db.run(
      `INSERT INTO cost_ledger (id, workspace_id, post_target_id, platform, month_key, millicents, reason, created_at)
       VALUES (?, ?, ?, 'x', ?, ?, 'Scheduled X API publish reservation', ?)`,
      generateId('cst'),
      workspaceId,
      targetId,
      monthKey,
      costMillicents,
      now.toISOString()
    );
  });

  return { allowed: true, budgetCents: ws.x_monthly_budget_cents, spentMillicents: currentSpent + costMillicents };
}

function refundXBudget(db: Db, workspaceId: string, targetId: string, costMillicents: number, now: Date): void {
  if (costMillicents <= 0) return;
  const ws = db.get<{ timezone: string; x_spent_month_key: string; x_spent_millicents: number }>(
    'SELECT timezone, x_spent_month_key, x_spent_millicents FROM workspaces WHERE id = ?',
    workspaceId
  );
  if (!ws) return;
  const monthKey = monthKeyInTimeZone(now, ws.timezone || 'America/New_York');
  if (ws.x_spent_month_key !== monthKey) return;
  const refunded = Math.max(0, ws.x_spent_millicents - costMillicents);
  db.run('UPDATE workspaces SET x_spent_millicents = ?, updated_at = ? WHERE id = ?', refunded, now.toISOString(), workspaceId);
  db.run(
    `INSERT INTO cost_ledger (id, workspace_id, post_target_id, platform, month_key, millicents, reason, created_at)
     VALUES (?, ?, ?, 'x', ?, ?, 'Refund: publish failed before transmission', ?)`,
    generateId('cst'),
    workspaceId,
    targetId,
    monthKey,
    -costMillicents,
    now.toISOString()
  );
}

export class Scheduler {
  private readonly db: Db;
  private readonly config: AppConfig;
  private readonly workerId: string;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private refreshTimer: ReturnType<typeof setInterval> | null = null;
  private analyticsTimer: ReturnType<typeof setInterval> | null = null;
  private ticking = false;
  private activeJobs = 0;

  constructor(db: Db, config: AppConfig) {
    this.db = db;
    this.config = config;
    this.workerId = `${os.hostname()}-${process.pid}`;
  }

  start(): void {
    if (!this.config.schedulerEnabled) return;
    this.recordHeartbeat();
    // Run initial recovery + materialization immediately on startup
    void this.tick();
    void this.refreshExpiringTokens();
    this.tickTimer = setInterval(() => void this.tick(), this.config.schedulerPollMs);
    this.refreshTimer = setInterval(() => void this.refreshExpiringTokens(), this.config.tokenRefreshIntervalMs);
    this.analyticsTimer = setInterval(() => void this.syncAllAnalytics(), this.config.analyticsSyncIntervalMs);
  }

  stop(): void {
    if (this.tickTimer) clearInterval(this.tickTimer);
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    if (this.analyticsTimer) clearInterval(this.analyticsTimer);
    this.tickTimer = null;
    this.refreshTimer = null;
    this.analyticsTimer = null;
  }

  private recordHeartbeat(): void {
    const now = new Date().toISOString();
    this.db.run(
      `INSERT INTO scheduler_state (key, value, updated_at) VALUES ('last_heartbeat', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      this.workerId,
      now
    );
  }

  /**
   * Materializes upcoming recurring post occurrences for the next 30 days.
   * Uses UNIQUE(recurrence_rule_id, recurrence_occurrence_key) so running repeatedly never duplicates posts.
   */
  materializeRecurrences(now = new Date()): number {
    const rules = this.db.all<{
      id: string;
      workspace_id: string;
      name: string;
      frequency: RecurrenceFrequency;
      interval_val: number;
      weekdays_json: string;
      day_of_month: number | null;
      time_of_day: string;
      timezone: string;
      starts_on: string;
      ends_on: string | null;
      max_occurrences: number | null;
      generated_count: number;
      template_payload_json: string;
      created_by: string | null;
    }>('SELECT * FROM recurrence_rules WHERE active = 1');

    const windowEnd = new Date(now.getTime() + 30 * 86_400_000);
    let created = 0;

    for (const rule of rules) {
      let occs;
      try {
        occs = computeOccurrencesInWindow(
          {
            frequency: rule.frequency,
            intervalVal: rule.interval_val,
            weekdays: JSON.parse(rule.weekdays_json || '[]'),
            dayOfMonth: rule.day_of_month,
            timeOfDay: rule.time_of_day,
            timezone: rule.timezone,
            startsOn: rule.starts_on,
            endsOn: rule.ends_on,
            maxOccurrences: rule.max_occurrences,
          },
          new Date(now.getTime() - 60_000),
          windowEnd,
          rule.generated_count
        );
      } catch {
        continue;
      }

      const payload = JSON.parse(rule.template_payload_json || '{}') as {
        title?: string;
        baseContent?: string;
        baseLink?: string;
        hashtags?: string[];
        mediaIds?: string[];
        targets?: Array<{
          accountId?: string | null;
          platform: string;
          accountType?: string;
          captionOverride?: string | null;
          titleOverride?: string | null;
          hashtagsOverride?: string[] | null;
          linkOverride?: string | null;
          mediaIdsOverride?: string[] | null;
          platformOptions?: Record<string, unknown>;
        }>;
      };

      for (const occ of occs) {
        const exists = this.db.get<{ id: string }>(
          'SELECT id FROM posts WHERE recurrence_rule_id = ? AND recurrence_occurrence_key = ?',
          rule.id,
          occ.occurrenceKey
        );
        if (exists) continue;

        const postId = generateId('pst');
        const ts = new Date().toISOString();
        this.db.transaction(() => {
          this.db.run(
            `INSERT INTO posts
             (id, workspace_id, title, base_content, base_link, hashtags_json, media_ids_json, status, scheduled_at_utc, scheduled_timezone, scheduled_local_iso, recurrence_rule_id, recurrence_occurrence_key, created_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'scheduled', ?, ?, ?, ?, ?, ?, ?, ?)`,
            postId,
            rule.workspace_id,
            payload.title || rule.name,
            payload.baseContent || '',
            payload.baseLink || '',
            JSON.stringify(payload.hashtags || []),
            JSON.stringify(payload.mediaIds || []),
            occ.utcIso,
            rule.timezone,
            occ.localIso,
            rule.id,
            occ.occurrenceKey,
            rule.created_by,
            ts,
            ts
          );

          for (const tgt of payload.targets || []) {
            const targetId = generateId('tgt');
            const status = tgt.platform === 'reddit' && !this.config.platforms.redditClientId ? 'manual_required' : 'scheduled';
            this.db.run(
              `INSERT INTO post_targets
               (id, post_id, workspace_id, account_id, platform, account_type, caption_override, title_override, hashtags_override_json, link_override, media_ids_override_json, platform_options_json, idempotency_key, status, scheduled_at_utc, max_attempts, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              targetId,
              postId,
              rule.workspace_id,
              tgt.accountId ?? null,
              tgt.platform,
              tgt.accountType || 'default',
              tgt.captionOverride ?? null,
              tgt.titleOverride ?? null,
              tgt.hashtagsOverride ? JSON.stringify(tgt.hashtagsOverride) : null,
              tgt.linkOverride ?? null,
              tgt.mediaIdsOverride ? JSON.stringify(tgt.mediaIdsOverride) : null,
              JSON.stringify(tgt.platformOptions || {}),
              `rec:${rule.id}:${occ.occurrenceKey}:${tgt.platform}:${tgt.accountId || 'none'}`,
              status,
              occ.utcIso,
              this.config.maxRetryAttempts,
              ts,
              ts
            );
          }

          this.db.run(
            'UPDATE recurrence_rules SET generated_count = generated_count + 1, last_generated_for = ?, updated_at = ? WHERE id = ?',
            occ.occurrenceKey,
            ts,
            rule.id
          );
        });
        created++;
      }
    }
    return created;
  }

  /**
   * Atomically claims due jobs using SQLite BEGIN IMMEDIATE + RETURNING.
   * Safe against server restarts, crashes, and overlapping polls.
   */
  claimDueTargets(limit: number, now = new Date()): TargetRow[] {
    if (limit <= 0) return [];
    const nowIso = now.toISOString();
    const leaseUntil = new Date(now.getTime() + LEASE_MS).toISOString();

    const ambiguousFound: TargetRow[] = [];
    const claimed = this.db.transaction(() => {
      // First: detect crashed jobs where final non-idempotent publish already started!
      // Do NOT auto-retry blindly (prevents duplicate publishing after mid-request crash).
      const ambiguous = this.db.all<TargetRow>(
        `SELECT * FROM post_targets
         WHERE status IN ('leased', 'publishing')
           AND lease_expires_at_utc < ?
           AND remote_publish_started_at IS NOT NULL
           AND platform != 'bluesky'`,
        nowIso
      );
      for (const amb of ambiguous) {
        this.db.run(
          `UPDATE post_targets
           SET status = 'failed', lease_owner = NULL, lease_expires_at_utc = NULL,
               last_error_code = 'crash_mid_publish',
               last_error_message = 'Server restarted while publishing this post.',
               last_error_action = 'Check the platform directly before clicking Retry to prevent a duplicate post.',
               updated_at = ?
           WHERE id = ?`,
          nowIso,
          amb.id
        );
        recomputeParentPostStatus(this.db, amb.post_id);
        ambiguousFound.push(amb);
      }

      const candidates = this.db.all<{ id: string }>(
        `SELECT t.id FROM post_targets t
         LEFT JOIN rate_limit_state rl ON rl.bucket_key = t.platform || ':' || COALESCE(t.account_id, 'global')
         WHERE (
           (t.status = 'scheduled' AND t.scheduled_at_utc <= ? AND (t.next_retry_at_utc IS NULL OR t.next_retry_at_utc <= ?))
           OR (t.status IN ('leased', 'publishing') AND t.lease_expires_at_utc < ? AND (t.remote_publish_started_at IS NULL OR t.platform = 'bluesky'))
         )
         AND (rl.cooldown_until_utc IS NULL OR rl.cooldown_until_utc <= ?)
         ORDER BY t.scheduled_at_utc ASC
         LIMIT ?`,
        nowIso,
        nowIso,
        nowIso,
        nowIso,
        limit
      );

      const out: TargetRow[] = [];
      for (const c of candidates) {
        const updated = this.db.get<TargetRow>(
          `UPDATE post_targets
           SET status = 'leased', lease_owner = ?, lease_expires_at_utc = ?, updated_at = ?
           WHERE id = ? AND status IN ('scheduled', 'leased', 'publishing')
           RETURNING *`,
          this.workerId,
          leaseUntil,
          nowIso,
          c.id
        );
        if (updated) out.push(updated);
      }
      return out;
    });

    // Emit crash-recovery notifications AFTER transaction commit (never async inside BEGIN IMMEDIATE).
    for (const amb of ambiguousFound) {
      void emitNotification(this.db, this.config, {
        workspaceId: amb.workspace_id,
        severity: 'warning',
        category: 'publish_failed',
        title: `Verify ${amb.platform} post after restart`,
        message:
          'The server restarted while sending this post. Meridian Social paused automatic retry to prevent duplicates. Verify whether it appeared before retrying.',
        actionUrl: '#/activity',
      });
    }

    return claimed;
  }

  async tick(now = new Date()): Promise<{ claimed: number; processed: number }> {
    if (this.ticking) return { claimed: 0, processed: 0 };
    this.ticking = true;
    try {
      this.recordHeartbeat();
      this.materializeRecurrences(now);
      const room = Math.max(0, this.config.schedulerMaxConcurrency - this.activeJobs);
      const claimed = this.claimDueTargets(room, now);
      if (claimed.length === 0) return { claimed: 0, processed: 0 };

      this.activeJobs += claimed.length;
      try {
        await Promise.all(claimed.map((t) => this.executeTarget(t, now)));
      } finally {
        this.activeJobs = Math.max(0, this.activeJobs - claimed.length);
      }
      return { claimed: claimed.length, processed: claimed.length };
    } finally {
      this.ticking = false;
    }
  }

  async executeTarget(target: TargetRow, now = new Date()): Promise<void> {
    const attemptNumber = target.attempts + 1;
    const startedAt = now.toISOString();
    const adapter = getAdapter(target.platform);

    const finishAttempt = (params: {
      outcome: 'success' | 'retryable_error' | 'fatal_error' | 'rate_limited' | 'auth_expired' | 'budget_blocked' | 'manual_required';
      httpStatus?: number | null;
      errorCode?: string | null;
      errorMessage?: string | null;
      actionableHint?: string | null;
      meta?: Record<string, unknown>;
    }) => {
      this.db.run(
        `INSERT INTO publish_attempts
         (id, post_target_id, attempt_number, started_at_utc, finished_at_utc, outcome, http_status, error_code, error_message, actionable_hint, response_meta_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        generateId('att'),
        target.id,
        attemptNumber,
        startedAt,
        new Date().toISOString(),
        params.outcome,
        params.httpStatus ?? null,
        params.errorCode ?? null,
        params.errorMessage ? redactSecrets(params.errorMessage).slice(0, 1000) : null,
        params.actionableHint ?? null,
        redactSecrets(JSON.stringify(params.meta ?? {}))
      );
    };

    if (!adapter) {
      this.db.run(
        `UPDATE post_targets SET status='failed', attempts=?, lease_owner=NULL, lease_expires_at_utc=NULL,
         last_error_code='unknown_platform', last_error_message=?, last_error_action='Remove or recreate this target.', updated_at=? WHERE id=?`,
        attemptNumber,
        `Unsupported platform: ${target.platform}`,
        new Date().toISOString(),
        target.id
      );
      recomputeParentPostStatus(this.db, target.post_id);
      return;
    }

    const post = this.db.get<PostRow>('SELECT * FROM posts WHERE id = ?', target.post_id);
    if (!post) {
      this.db.run(`UPDATE post_targets SET status='cancelled', lease_owner=NULL, lease_expires_at_utc=NULL WHERE id=?`, target.id);
      return;
    }

    // Reddit closed-API graceful handoff
    if (target.platform === 'reddit' && !target.account_id) {
      this.db.run(
        `UPDATE post_targets SET status='manual_required', lease_owner=NULL, lease_expires_at_utc=NULL,
         last_error_code='reddit_api_closed', last_error_message='Reddit closed new public Data API requests on Oct 31, 2026.',
         last_error_action='Use the Assisted Manual Handoff button to copy title/body and open reddit.com/submit.', updated_at=? WHERE id=?`,
        new Date().toISOString(),
        target.id
      );
      finishAttempt({
        outcome: 'manual_required',
        errorCode: 'reddit_api_closed',
        errorMessage: 'No legacy Reddit API account connected; flagged for manual handoff.',
        actionableHint: 'Click "Open Reddit Submit" in Posts/Activity.',
      });
      await emitNotification(this.db, this.config, {
        workspaceId: target.workspace_id,
        severity: 'warning',
        category: 'manual_reminder',
        title: `Manual Reddit post ready: ${(target.title_override || post.title || 'Scheduled post').slice(0, 80)}`,
        message: 'Reddit closed new public Data API requests (Oct 31, 2026). Open Meridian Social to copy text/media and publish manually in one click.',
        actionUrl: '#/posts',
      });
      recomputeParentPostStatus(this.db, target.post_id);
      return;
    }

    if (!target.account_id) {
      this.db.run(
        `UPDATE post_targets SET status='failed', attempts=?, lease_owner=NULL, lease_expires_at_utc=NULL,
         last_error_code='no_account', last_error_message='No connected account assigned to this target.',
         last_error_action='Connect an account in Accounts and assign it to this post.', updated_at=? WHERE id=?`,
        attemptNumber,
        new Date().toISOString(),
        target.id
      );
      finishAttempt({ outcome: 'fatal_error', errorCode: 'no_account', errorMessage: 'No social account assigned.' });
      recomputeParentPostStatus(this.db, target.post_id);
      return;
    }

    const accountRow = this.db.get<AccountRow>('SELECT * FROM social_accounts WHERE id = ?', target.account_id);
    if (!accountRow) {
      this.db.run(
        `UPDATE post_targets SET status='failed', attempts=?, lease_owner=NULL, lease_expires_at_utc=NULL,
         last_error_code='account_deleted', last_error_message='The target account was disconnected or removed.',
         last_error_action='Reconnect the account and reschedule.', updated_at=? WHERE id=?`,
        attemptNumber,
        new Date().toISOString(),
        target.id
      );
      finishAttempt({ outcome: 'fatal_error', errorCode: 'account_deleted', errorMessage: 'Social account no longer exists.' });
      recomputeParentPostStatus(this.db, target.post_id);
      return;
    }

    let account = decryptAccountRow(accountRow, this.config);

    // Pre-flight token refresh if expired or within 5 minutes of expiry
    const canSelfRefresh = Boolean(
      account.refreshToken || account.platform === 'instagram' || account.platform === 'threads'
    );
    if (
      account.tokenExpiresAt &&
      Date.parse(account.tokenExpiresAt) < now.getTime() + 5 * 60_000 &&
      adapter.refreshToken &&
      canSelfRefresh
    ) {
      try {
        const refreshed = await adapter.refreshToken(this.config, account);
        this.saveRefreshedToken(accountRow, refreshed.accessToken, refreshed.refreshToken ?? account.refreshToken, refreshed.expiresAt);
        account = { ...account, accessToken: refreshed.accessToken, refreshToken: refreshed.refreshToken ?? account.refreshToken, tokenExpiresAt: refreshed.expiresAt };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.db.run(`UPDATE social_accounts SET status='needs_reconnect', last_error=?, updated_at=? WHERE id=?`, redactSecrets(msg), new Date().toISOString(), accountRow.id);
        this.db.run(
          `UPDATE post_targets SET status='failed', attempts=?, lease_owner=NULL, lease_expires_at_utc=NULL,
           last_error_code='token_refresh_failed', last_error_message=?, last_error_action='Reconnect this account in Accounts and click Retry.', updated_at=? WHERE id=?`,
          attemptNumber,
          redactSecrets(msg),
          new Date().toISOString(),
          target.id
        );
        finishAttempt({ outcome: 'auth_expired', errorCode: 'token_refresh_failed', errorMessage: msg, actionableHint: 'Reconnect account in Accounts.' });
        await emitNotification(this.db, this.config, {
          workspaceId: target.workspace_id,
          severity: 'error',
          category: 'token_expired',
          title: `${adapter.capabilities.name} token expired`,
          message: `Could not refresh ${account.displayName}: ${redactSecrets(msg)}`,
          actionUrl: '#/accounts',
        });
        recomputeParentPostStatus(this.db, target.post_id);
        return;
      }
    }

    const title = target.title_override ?? post.title;
    const caption = target.caption_override ?? post.base_content;
    const link = target.link_override ?? post.base_link;
    const hashtags = JSON.parse(target.hashtags_override_json ?? post.hashtags_json ?? '[]') as string[];
    const mediaIds = JSON.parse(target.media_ids_override_json ?? post.media_ids_json ?? '[]') as string[];
    let options = JSON.parse(target.platform_options_json || '{}') as Record<string, unknown>;

    // Enforce X workspace monthly spend cap BEFORE calling X API
    let reservedXMillicents = 0;
    if (target.platform === 'x' && adapter.estimateCostMillicents) {
      const est = adapter.estimateCostMillicents({ caption, link, config: this.config });
      const check = reserveXBudgetIfAllowed(this.db, target.workspace_id, target.id, est, now);
      if (!check.allowed) {
        const msg = `Blocked by X monthly spend cap ($${(check.budgetCents / 100).toFixed(2)} cap, ~$${(est / 100000).toFixed(3)} estimated for this post).`;
        this.db.run(
          `UPDATE post_targets SET status='blocked_budget', attempts=?, estimated_cost_millicents=?, lease_owner=NULL, lease_expires_at_utc=NULL,
           last_error_code='x_budget_cap', last_error_message=?, last_error_action='Raise the X monthly cap in Settings > Workspaces (and ensure console.x.com credits are funded), or remove the link/skip X.', updated_at=? WHERE id=?`,
          attemptNumber,
          est,
          msg,
          new Date().toISOString(),
          target.id
        );
        finishAttempt({ outcome: 'budget_blocked', errorCode: 'x_budget_cap', errorMessage: msg });
        await emitNotification(this.db, this.config, {
          workspaceId: target.workspace_id,
          severity: 'warning',
          category: 'budget_cap',
          title: 'X post paused by spend cap',
          message: msg,
          actionUrl: '#/settings',
        });
        recomputeParentPostStatus(this.db, target.post_id);
        return;
      }
      reservedXMillicents = est;
    }

    // Resolve media files & signed URLs
    const mediaAssets: MediaAssetRecord[] = [];
    const mediaFilePaths: string[] = [];
    const signedMediaUrls: string[] = [];
    for (const mid of mediaIds) {
      const asset = this.db.get<MediaAssetRecord>('SELECT * FROM media_assets WHERE id = ? AND workspace_id = ?', mid, target.workspace_id);
      if (!asset) continue;
      const fp = getMediaFilePath(this.config, asset);
      if (!fs.existsSync(fp)) continue;
      mediaAssets.push(asset);
      mediaFilePaths.push(fp);
      signedMediaUrls.push(buildSignedPublicMediaUrl(this.config, asset.id, 3600));
    }

    // Mark status = 'publishing' and increment attempts BEFORE calling remote API
    this.db.run(
      `UPDATE post_targets SET status='publishing', attempts=?, estimated_cost_millicents=?, updated_at=? WHERE id=?`,
      attemptNumber,
      reservedXMillicents,
      new Date().toISOString(),
      target.id
    );
    recomputeParentPostStatus(this.db, target.post_id);

    let transmittedFinal = false;

    try {
      const result = await adapter.publish(this.config, account, {
        targetId: target.id,
        idempotencyKey: target.idempotency_key,
        title,
        caption,
        hashtags,
        link,
        media: mediaAssets,
        mediaFilePaths,
        signedMediaUrls,
        options,
        saveResumeState: (patch) => {
          const prevResume = (options._resume as Record<string, unknown> | undefined) || {};
          options = { ...options, _resume: { ...prevResume, ...patch } };
          this.db.run(
            'UPDATE post_targets SET platform_options_json = ?, updated_at = ? WHERE id = ?',
            JSON.stringify(options),
            new Date().toISOString(),
            target.id
          );
        },
        markFinalPublishStarted: () => {
          transmittedFinal = true;
          this.db.run(
            'UPDATE post_targets SET remote_publish_started_at = ?, updated_at = ? WHERE id = ?',
            new Date().toISOString(),
            new Date().toISOString(),
            target.id
          );
        },
        getMediaById: (mediaId) => {
          const a = this.db.get<MediaAssetRecord>('SELECT * FROM media_assets WHERE id = ? AND workspace_id = ?', mediaId, target.workspace_id);
          if (!a) return null;
          const fp = getMediaFilePath(this.config, a);
          if (!fs.existsSync(fp)) return null;
          return { asset: a, filePath: fp, signedUrl: buildSignedPublicMediaUrl(this.config, a.id, 3600) };
        },
      });

      const doneAt = new Date().toISOString();
      this.db.run(
        `UPDATE post_targets
         SET status='published', remote_post_id=?, remote_post_url=?, published_at_utc=?,
             lease_owner=NULL, lease_expires_at_utc=NULL, next_retry_at_utc=NULL,
             last_error_code=NULL, last_error_message=NULL, last_error_action=NULL, updated_at=?
         WHERE id=?`,
        result.remotePostId,
        result.remotePostUrl,
        doneAt,
        doneAt,
        target.id
      );
      finishAttempt({ outcome: 'success', meta: result.meta });
      logActivity(this.db, {
        workspaceId: target.workspace_id,
        action: 'post.published',
        entityType: 'post_target',
        entityId: target.id,
        summary: `Published to ${adapter.capabilities.name} (${account.displayName})`,
        meta: { postId: target.post_id, remotePostId: result.remotePostId, url: result.remotePostUrl },
      });
    } catch (err) {
      const pErr =
        err instanceof PlatformError
          ? err
          : new PlatformError({
              kind: 'transient',
              code: 'unexpected_error',
              message: err instanceof Error ? err.message : String(err),
              actionableHint: 'Inspect activity logs and retry.',
            });

      // Refund X reservation whenever X definitely rejected the post (or failed before transmitting).
      // Only keep the reservation on ambiguous timeouts where the tweet may have succeeded.
      const definitelyNotCreated =
        !transmittedFinal ||
        pErr.kind === 'auth_expired' ||
        pErr.kind === 'paid_required' ||
        pErr.kind === 'policy_blocked' ||
        pErr.kind === 'rate_limited' ||
        pErr.kind === 'validation';
      if (reservedXMillicents > 0 && definitelyNotCreated) {
        refundXBudget(this.db, target.workspace_id, target.id, reservedXMillicents, now);
      }

      if (pErr.kind === 'auth_expired') {
        this.db.run(
          `UPDATE social_accounts SET status='needs_reconnect', last_error=?, updated_at=? WHERE id=?`,
          redactSecrets(pErr.message),
          new Date().toISOString(),
          accountRow.id
        );
      }

      if (pErr.kind === 'rate_limited') {
        const cooldownMs = (pErr.retryAfterSec ?? 60) * 1000;
        const bucketKey = `${target.platform}:${target.account_id}`;
        this.db.run(
          `INSERT INTO rate_limit_state (bucket_key, remaining, cooldown_until_utc, updated_at)
           VALUES (?, 0, ?, ?)
           ON CONFLICT(bucket_key) DO UPDATE SET remaining = 0, cooldown_until_utc = excluded.cooldown_until_utc, updated_at = excluded.updated_at`,
          bucketKey,
          new Date(Date.now() + cooldownMs).toISOString(),
          new Date().toISOString()
        );
      }

      // HTTP 429 / RATELIMIT explicitly rejects the post without creating it, so retrying is always duplicate-safe.
      // Transient 5xx/network errors are auto-retried only before final transmission (or on Bluesky's deterministic rkey).
      const safeToRetryAfterSend = pErr.kind === 'rate_limited' || target.platform === 'bluesky';
      const canAutoRetry =
        (pErr.kind === 'transient' || pErr.kind === 'rate_limited') &&
        attemptNumber < target.max_attempts &&
        (!transmittedFinal || safeToRetryAfterSend);

      const ts = new Date().toISOString();
      if (canAutoRetry) {
        const delayMs = computeBackoffDelayMs(attemptNumber, pErr.retryAfterSec);
        const nextRetryAt = new Date(now.getTime() + delayMs).toISOString();
        this.db.run(
          `UPDATE post_targets
           SET status='scheduled', next_retry_at_utc=?, lease_owner=NULL, lease_expires_at_utc=NULL,
               remote_publish_started_at=CASE WHEN platform='bluesky' THEN remote_publish_started_at ELSE NULL END,
               last_error_code=?, last_error_message=?, last_error_action=?, updated_at=?
           WHERE id=?`,
          nextRetryAt,
          pErr.code,
          redactSecrets(pErr.message),
          pErr.actionableHint,
          ts,
          target.id
        );
        finishAttempt({
          outcome: pErr.kind === 'rate_limited' ? 'rate_limited' : 'retryable_error',
          httpStatus: pErr.httpStatus,
          errorCode: pErr.code,
          errorMessage: pErr.message,
          actionableHint: `Retry #${attemptNumber + 1} scheduled at ${nextRetryAt}. ${pErr.actionableHint}`,
        });
      } else {
        this.db.run(
          `UPDATE post_targets
           SET status='failed', lease_owner=NULL, lease_expires_at_utc=NULL, next_retry_at_utc=NULL,
               last_error_code=?, last_error_message=?, last_error_action=?, updated_at=?
           WHERE id=?`,
          pErr.code,
          redactSecrets(pErr.message),
          pErr.actionableHint,
          ts,
          target.id
        );
        finishAttempt({
          outcome: pErr.kind === 'auth_expired' ? 'auth_expired' : pErr.kind === 'paid_required' ? 'budget_blocked' : 'fatal_error',
          httpStatus: pErr.httpStatus,
          errorCode: pErr.code,
          errorMessage: pErr.message,
          actionableHint: pErr.actionableHint,
        });
        await emitNotification(this.db, this.config, {
          workspaceId: target.workspace_id,
          severity: 'error',
          category: 'publish_failed',
          title: `${adapter.capabilities.name} publish failed`,
          message: `${redactSecrets(pErr.message)} — ${pErr.actionableHint}`,
          actionUrl: '#/activity',
        });
        logActivity(this.db, {
          workspaceId: target.workspace_id,
          action: 'post.failed',
          entityType: 'post_target',
          entityId: target.id,
          summary: `Failed publishing to ${adapter.capabilities.name}: ${pErr.code}`,
          meta: { message: pErr.message },
        });
      }
    }

    recomputeParentPostStatus(this.db, target.post_id);
  }

  private saveRefreshedToken(accountRow: AccountRow, accessToken: string, refreshToken: string | null, expiresAt: string | null): void {
    const aad = `${accountRow.id}:${accountRow.platform}`;
    const accessEnc = encryptSecret(accessToken, this.config.encryptionKey, this.config.encryptionKeyId, aad);
    const refreshEnc = refreshToken ? encryptSecret(refreshToken, this.config.encryptionKey, this.config.encryptionKeyId, aad) : null;
    const now = new Date().toISOString();
    this.db.run(
      `UPDATE social_accounts
       SET access_token_enc = ?, refresh_token_enc = ?, token_expires_at = ?, token_last_refreshed_at = ?,
           status = CASE WHEN status IN ('expired','expiring','needs_reconnect') THEN 'connected' ELSE status END,
           last_error = NULL, updated_at = ?
       WHERE id = ?`,
      accessEnc,
      refreshEnc,
      expiresAt,
      now,
      now,
      accountRow.id
    );
  }

  /**
   * Proactively refreshes tokens well before expiration (e.g. Meta 60-day IG/Threads refreshed
   * once ≥24h old and <20 days left; TikTok/Pinterest/YouTube/Bluesky refreshed when <12h left).
   * Also emits expiry alerts for non-refreshable tokens like LinkedIn personal 60-day tokens!
   */
  async refreshExpiringTokens(now = new Date()): Promise<number> {
    const accounts = this.db.all<AccountRow>(
      `SELECT * FROM social_accounts WHERE status IN ('connected', 'expiring', 'sandbox') AND token_expires_at IS NOT NULL`
    );
    let refreshedCount = 0;

    for (const row of accounts) {
      const adapter = getAdapter(row.platform);
      if (!adapter) continue;
      const expMs = Date.parse(row.token_expires_at!);
      if (Number.isNaN(expMs)) continue;
      const msLeft = expMs - now.getTime();
      const daysLeft = msLeft / 86_400_000;

      // Non-refreshable tokens (LinkedIn self-serve personal 60-day token): warn clearly
      if (!adapter.refreshToken) {
        if (daysLeft <= 0) {
          this.db.run(`UPDATE social_accounts SET status='expired', updated_at=? WHERE id=?`, now.toISOString(), row.id);
          await emitNotification(this.db, this.config, {
            workspaceId: row.workspace_id,
            severity: 'error',
            category: 'token_expired',
            title: `Reconnect ${adapter.capabilities.name}: ${row.display_name}`,
            message: 'This token has expired and requires re-authorization.',
            actionUrl: '#/accounts',
            dedupeWindowMinutes: 24 * 60,
          });
        } else if (daysLeft <= 10) {
          this.db.run(`UPDATE social_accounts SET status='expiring', updated_at=? WHERE id=?`, now.toISOString(), row.id);
          await emitNotification(this.db, this.config, {
            workspaceId: row.workspace_id,
            severity: 'warning',
            category: 'token_expiring',
            title: `${adapter.capabilities.name} token expires in ${Math.ceil(daysLeft)} days`,
            message: `Reconnect ${row.display_name} soon to prevent missed scheduled posts.`,
            actionUrl: '#/accounts',
            dedupeWindowMinutes: 24 * 60,
          });
        }
        continue;
      }

      // Meta 60-day tokens: refresh when <20 days left (and token is ≥24h old)
      const isLongLivedMeta = row.platform === 'instagram' || row.platform === 'threads';
      const lastRefreshMs = row.token_last_refreshed_at ? Date.parse(row.token_last_refreshed_at) : 0;
      const shouldRefresh = isLongLivedMeta
        ? daysLeft < 20 && now.getTime() - lastRefreshMs > 24 * 3600_000
        : msLeft < 12 * 3600_000;

      if (!shouldRefresh) continue;

      try {
        const dec = decryptAccountRow(row, this.config);
        const res = await adapter.refreshToken(this.config, dec);
        this.saveRefreshedToken(row, res.accessToken, res.refreshToken ?? dec.refreshToken, res.expiresAt);
        refreshedCount++;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.db.run(
          `UPDATE social_accounts SET status='expiring', last_error=?, updated_at=? WHERE id=?`,
          redactSecrets(msg),
          now.toISOString(),
          row.id
        );
        await emitNotification(this.db, this.config, {
          workspaceId: row.workspace_id,
          severity: 'warning',
          category: 'token_expiring',
          title: `Auto-refresh failed for ${adapter.capabilities.name}`,
          message: `${row.display_name}: ${redactSecrets(msg)}`,
          actionUrl: '#/accounts',
          dedupeWindowMinutes: 12 * 60,
        });
      }
    }
    return refreshedCount;
  }

  async syncAllAnalytics(workspaceId?: string): Promise<number> {
    const accounts = workspaceId
      ? this.db.all<AccountRow>(`SELECT * FROM social_accounts WHERE workspace_id = ? AND status IN ('connected', 'sandbox', 'expiring')`, workspaceId)
      : this.db.all<AccountRow>(`SELECT * FROM social_accounts WHERE status IN ('connected', 'sandbox', 'expiring')`);

    let synced = 0;
    for (const row of accounts) {
      const adapter = getAdapter(row.platform);
      if (!adapter?.fetchAnalytics) continue;
      // Avoid burning paid X credits automatically unless workspace explicitly budgets for X
      if (row.platform === 'x') {
        const ws = this.db.get<{ x_monthly_budget_cents: number }>('SELECT x_monthly_budget_cents FROM workspaces WHERE id = ?', row.workspace_id);
        if (!ws || ws.x_monthly_budget_cents <= 0) continue;
      }

      try {
        const dec = decryptAccountRow(row, this.config);
        const items = await adapter.fetchAnalytics(this.config, dec);
        const nowIso = new Date().toISOString();
        this.db.transaction(() => {
          for (const item of items) {
            const linked = item.remotePostId !== '__account__'
              ? this.db.get<{ id: string }>('SELECT id FROM post_targets WHERE account_id = ? AND remote_post_id = ?', row.id, item.remotePostId)
              : undefined;
            this.db.run(
              `INSERT INTO analytics_snapshots
               (id, workspace_id, account_id, platform, post_target_id, remote_post_id, metric_date, published_at_utc, impressions, reach, likes, comments, shares, saves, clicks, views, followers, raw_json, captured_at_utc)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(account_id, remote_post_id, metric_date) DO UPDATE SET
                 impressions=excluded.impressions, reach=excluded.reach, likes=excluded.likes,
                 comments=excluded.comments, shares=excluded.shares, saves=excluded.saves,
                 clicks=excluded.clicks, views=excluded.views, followers=excluded.followers,
                 post_target_id=COALESCE(excluded.post_target_id, analytics_snapshots.post_target_id),
                 captured_at_utc=excluded.captured_at_utc`,
              generateId('anl'),
              row.workspace_id,
              row.id,
              row.platform,
              linked?.id ?? null,
              item.remotePostId,
              item.metricDate,
              item.publishedAtUtc,
              item.impressions,
              item.reach,
              item.likes,
              item.comments,
              item.shares,
              item.saves,
              item.clicks,
              item.views,
              item.followers,
              JSON.stringify(item.raw ?? {}),
              nowIso
            );
          }
          this.db.run('UPDATE social_accounts SET last_synced_at = ?, updated_at = ? WHERE id = ?', nowIso, nowIso, row.id);
        });
        synced += items.length;
      } catch {
        // Keep analytics sync non-fatal
      }
    }
    return synced;
  }
}
