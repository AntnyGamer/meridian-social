import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../server/config.js';
import { Db, seedDefaultWorkspaces } from '../server/db.js';
import { encryptSecret } from '../server/crypto.js';
import { computeBackoffDelayMs, Scheduler } from '../server/scheduler.js';

function makeEnv() {
  const config = loadConfig({ NODE_ENV: 'test', SCHEDULER_ENABLED: 'false' });
  const db = new Db(':memory:');
  seedDefaultWorkspaces(db, 'America/New_York');
  const scheduler = new Scheduler(db, config);
  return { config, db, scheduler };
}

function seedAccount(db: Db, config: ReturnType<typeof loadConfig>, id: string, platform: string, token = 'tok', expiresAt: string | null = null) {
  const now = new Date().toISOString();
  db.run(
    `INSERT INTO social_accounts (id, workspace_id, platform, account_type, external_id, handle, display_name, access_token_enc, token_expires_at, status, created_at, updated_at)
     VALUES (?, 'ws_moral_coalition', ?, 'profile', ?, 'tmc', 'TMC', ?, ?, 'connected', ?, ?)`,
    id,
    platform,
    `ext_${id}`,
    encryptSecret(token, config.encryptionKey, config.encryptionKeyId, `${id}:${platform}`),
    expiresAt,
    now,
    now
  );
}

test('computeBackoffDelayMs respects Retry-After and scales exponentially', () => {
  assert.equal(computeBackoffDelayMs(1, 120), 120_000);
  const d1 = computeBackoffDelayMs(1);
  const d2 = computeBackoffDelayMs(2);
  assert.ok(d1 >= 30_000 && d1 <= 36_000);
  assert.ok(d2 >= 120_000 && d2 <= 144_000);
});

test('Atomic claim prevents duplicate claiming and pauses non-idempotent mid-publish crash', () => {
  const { db, config, scheduler } = makeEnv();
  seedAccount(db, config, 'acc_ig', 'instagram');
  seedAccount(db, config, 'acc_bs', 'bluesky');
  const now = new Date('2026-12-30T18:00:00Z');
  const pastLease = new Date('2026-12-30T17:50:00Z').toISOString();

  db.run(`INSERT INTO posts (id, workspace_id, title, base_content, status, scheduled_at_utc, created_at, updated_at) VALUES ('p1', 'ws_moral_coalition', 'T', 'Body', 'publishing', ?, ?, ?)`, now.toISOString(), now.toISOString(), now.toISOString());
  // Crashed Instagram target mid-final-publish -> MUST fail safely for manual check (no dup!)
  db.run(
    `INSERT INTO post_targets (id, post_id, workspace_id, account_id, platform, idempotency_key, status, scheduled_at_utc, lease_expires_at_utc, remote_publish_started_at, created_at, updated_at)
     VALUES ('t_ig', 'p1', 'ws_moral_coalition', 'acc_ig', 'instagram', 'k_ig', 'publishing', ?, ?, ?, ?, ?)`,
    now.toISOString(), pastLease, pastLease, now.toISOString(), now.toISOString()
  );
  // Crashed Bluesky target -> SAFE to reclaim because putRecord uses deterministic rkey!
  db.run(
    `INSERT INTO post_targets (id, post_id, workspace_id, account_id, platform, idempotency_key, status, scheduled_at_utc, lease_expires_at_utc, remote_publish_started_at, created_at, updated_at)
     VALUES ('t_bs', 'p1', 'ws_moral_coalition', 'acc_bs', 'bluesky', 'k_bs', 'publishing', ?, ?, ?, ?, ?)`,
    now.toISOString(), pastLease, pastLease, now.toISOString(), now.toISOString()
  );

  const first = scheduler.claimDueTargets(10, now);
  assert.deepEqual(first.map((t) => t.id), ['t_bs']);

  const igRow = db.get<{ status: string; last_error_code: string }>('SELECT status, last_error_code FROM post_targets WHERE id = ?', 't_ig');
  assert.equal(igRow?.status, 'failed');
  assert.equal(igRow?.last_error_code, 'crash_mid_publish');

  // Re-claiming while lease is active must return EMPTY (no double-publish!)
  const second = scheduler.claimDueTargets(10, now);
  assert.equal(second.length, 0);
  db.close();
});

test('Recurrence materializer is idempotent across repeated ticks', () => {
  const { db, scheduler } = makeEnv();
  const now = new Date('2026-12-30T12:00:00Z');
  db.run(
    `INSERT INTO recurrence_rules (id, workspace_id, name, frequency, interval_val, weekdays_json, time_of_day, timezone, starts_on, ends_on, active, template_payload_json, created_at, updated_at)
     VALUES ('r1', 'ws_moral_coalition', 'Daily Thought', 'daily', 1, '[]', '10:00', 'America/New_York', '2026-12-30', '2027-01-03', 1, ?, ?, ?)`,
    JSON.stringify({ title: 'Daily', baseContent: 'Hello', targets: [{ platform: 'bluesky' }] }),
    now.toISOString(),
    now.toISOString()
  );
  const c1 = scheduler.materializeRecurrences(now);
  const c2 = scheduler.materializeRecurrences(now);
  const c3 = scheduler.materializeRecurrences(now);
  assert.equal(c1, 5);
  assert.equal(c2, 0);
  assert.equal(c3, 0);
  const totalPosts = db.get<{ c: number }>('SELECT COUNT(*) AS c FROM posts')?.c;
  assert.equal(totalPosts, 5);
  db.close();
});

test('X monthly budget cap blocks spend at $0 cap and refunds on HTTP 429', async () => {
  const { db, config, scheduler } = makeEnv();
  seedAccount(db, config, 'acc_x', 'x');
  const now = new Date('2026-12-30T15:00:00Z');
  db.run(`INSERT INTO posts (id, workspace_id, title, base_content, base_link, status, scheduled_at_utc, created_at, updated_at) VALUES ('px', 'ws_moral_coalition', '', 'Check this out', 'https://themoralcoalition.org', 'scheduled', ?, ?, ?)`, now.toISOString(), now.toISOString(), now.toISOString());
  db.run(`INSERT INTO post_targets (id, post_id, workspace_id, account_id, platform, idempotency_key, status, scheduled_at_utc, created_at, updated_at) VALUES ('tx', 'px', 'ws_moral_coalition', 'acc_x', 'x', 'kx1', 'scheduled', ?, ?, ?)`, now.toISOString(), now.toISOString(), now.toISOString());

  // Default cap is $0.00 -> blocked_budget!
  await scheduler.tick(now);
  let row = db.get<{ status: string; last_error_code: string }>('SELECT status, last_error_code FROM post_targets WHERE id = ?', 'tx');
  assert.equal(row?.status, 'blocked_budget');
  assert.equal(row?.last_error_code, 'x_budget_cap');

  // Raise cap to $1.00 and mock X returning 429 -> must schedule retry AND refund reservation!
  db.run(`UPDATE workspaces SET x_monthly_budget_cents = 100 WHERE id = 'ws_moral_coalition'`);
  db.run(`UPDATE post_targets SET status='scheduled', scheduled_at_utc=?, attempts=0, next_retry_at_utc=NULL WHERE id='tx'`, now.toISOString());

  const origFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ detail: 'Rate limit exceeded' }), {
      status: 429,
      headers: { 'Content-Type': 'application/json', 'Retry-After': '180' },
    });
  try {
    await scheduler.tick(now);
  } finally {
    globalThis.fetch = origFetch;
  }

  row = db.get<{ status: string; last_error_code: string }>('SELECT status, last_error_code FROM post_targets WHERE id = ?', 'tx');
  assert.equal(row?.status, 'scheduled');
  assert.equal(row?.last_error_code, 'http_429');
  const ws = db.get<{ x_spent_millicents: number }>('SELECT x_spent_millicents FROM workspaces WHERE id = ?', 'ws_moral_coalition');
  assert.equal(ws?.x_spent_millicents, 0, 'X spend reservation must be refunded on 429 rejection');
  db.close();
});

test('Pre-flight token refresh fires for Threads even without separate refreshToken', async () => {
  const { db, config, scheduler } = makeEnv();
  const soon = new Date(Date.now() + 60_000).toISOString();
  seedAccount(db, config, 'acc_th', 'threads', 'old_threads_tok', soon);
  const now = new Date();
  db.run(`INSERT INTO posts (id, workspace_id, title, base_content, status, scheduled_at_utc, created_at, updated_at) VALUES ('pt', 'ws_moral_coalition', '', 'Threads post', 'scheduled', ?, ?, ?)`, now.toISOString(), now.toISOString(), now.toISOString());
  db.run(`INSERT INTO post_targets (id, post_id, workspace_id, account_id, platform, idempotency_key, status, scheduled_at_utc, created_at, updated_at) VALUES ('tt', 'pt', 'ws_moral_coalition', 'acc_th', 'threads', 'kt1', 'scheduled', ?, ?, ?)`, now.toISOString(), now.toISOString(), now.toISOString());

  const calls: string[] = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    calls.push(u);
    if (u.includes('refresh_access_token')) {
      return new Response(JSON.stringify({ access_token: 'new_threads_tok', expires_in: 5184000 }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u.endsWith('/threads')) {
      return new Response(JSON.stringify({ id: 'cont_1' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u.endsWith('/threads_publish')) {
      return new Response(JSON.stringify({ id: 'th_post_99' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify({ permalink: 'https://www.threads.net/@tmc/post/99' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    await scheduler.tick(now);
  } finally {
    globalThis.fetch = origFetch;
  }

  assert.ok(calls.some((u) => u.includes('refresh_access_token')), 'Must refresh Threads token before publish');
  const row = db.get<{ status: string; remote_post_id: string }>('SELECT status, remote_post_id FROM post_targets WHERE id = ?', 'tt');
  assert.equal(row?.status, 'published');
  assert.equal(row?.remote_post_id, 'th_post_99');
  db.close();
});
