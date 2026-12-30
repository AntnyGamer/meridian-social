import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { loadConfig } from '../server/config.js';
import { Db } from '../server/db.js';
import { Scheduler } from '../server/scheduler.js';
import { createAppServer } from '../server/app.js';
import { computeWorkspaceAnalytics } from '../server/analytics.js';
import { signMediaAccess } from '../server/crypto.js';

test('End-to-end API lifecycle: auth bootstrap, CSRF, workspace isolation, scheduling, CSV formula defense, hot backup', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meridian-e2e-'));
  const config = loadConfig({
    NODE_ENV: 'test',
    DATA_DIR: tmpDir,
    DB_PATH: path.join(tmpDir, 'test.sqlite'),
    MEDIA_DIR: path.join(tmpDir, 'media'),
    BACKUP_DIR: path.join(tmpDir, 'backups'),
    COOKIE_SECURE: 'false',
    SCHEDULER_ENABLED: 'false',
  });
  const db = new Db(config.dbPath);
  const scheduler = new Scheduler(db, config);
  const server = createAppServer(db, config, scheduler);

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;
  let cookie = '';

  const req = async (p: string, init: RequestInit = {}) => {
    const res = await fetch(`${base}${p}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(cookie ? { Cookie: cookie } : {}),
        ...(init.headers || {}),
      },
    });
    return res;
  };

  try {
    // 1. Unauthenticated private route rejected
    const unauth = await req('/api/workspaces');
    assert.equal(unauth.status, 401);

    // 2. First-run setup creates admin + default TMC & Personal workspaces
    const setupRes = await req('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({
        email: 'admin@themoralcoalition.org',
        displayName: 'Coalition Admin',
        password: 'StrongPassword#2026',
        timezone: 'America/New_York',
      }),
    });
    assert.equal(setupRes.status, 201);
    cookie = (setupRes.headers.get('set-cookie') || '').split(';')[0];
    assert.ok(cookie.startsWith('meridian_session='));

    // 3. Second setup attempt MUST be forbidden
    const setupAgain = await req('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({ email: 'evil@example.com', password: 'StrongPassword#2026' }),
    });
    assert.equal(setupAgain.status, 403);

    // 4. Cross-site CSRF Origin rejected
    const csrfRes = await req('/api/workspaces', {
      method: 'POST',
      headers: { Origin: 'https://evil.example.com' },
      body: JSON.stringify({ name: 'Hijack' }),
    });
    assert.equal(csrfRes.status, 403);

    // 5. Default TMC workspace present (single-organization mode)
    const wsData = (await (await req('/api/workspaces')).json()) as { workspaces: Array<{ id: string; name: string }> };
    assert.equal(wsData.workspaces.length, 1);
    assert.equal(wsData.workspaces[0].name, 'The Moral Coalition');

    // 6. Platforms endpoint exposes only the 8 free automated platforms (excludes removed X and Reddit)
    const platRes = (await (await req('/api/platforms')).json()) as { platforms: Array<{ id: string }> };
    assert.equal(platRes.platforms.length, 8);
    assert.ok(!platRes.platforms.some((p) => p.id === 'reddit'), 'Reddit must be excluded');
    assert.ok(!platRes.platforms.some((p) => p.id === 'x'), 'Paid X must be excluded');

    // Reject X schedule attempt cleanly
    const xBlock = await req('/api/posts', {
      method: 'POST',
      body: JSON.stringify({
        workspaceId: 'ws_moral_coalition',
        title: 'Blocked X',
        baseContent: 'Should reject',
        mode: 'schedule',
        scheduledLocalIso: '2026-12-31T10:00',
        scheduledTimezone: 'America/New_York',
        targets: [{ platform: 'x', accountId: null }],
      }),
    });
    assert.equal(xBlock.status, 400);

    // 7. Schedule post on automated platform (with spreadsheet formula payload to test CSV export neutralization!)
    const postRes = await req('/api/posts', {
      method: 'POST',
      body: JSON.stringify({
        workspaceId: 'ws_moral_coalition',
        title: '=HYPERLINK("http://evil")',
        baseContent: 'Moral Coalition public update #Ethics',
        mode: 'schedule',
        scheduledLocalIso: '2026-12-31T09:00',
        scheduledTimezone: 'America/New_York',
        targets: [{ platform: 'bluesky', accountId: null }],
      }),
    });
    assert.equal(postRes.status, 201);
    const { post } = (await postRes.json()) as { post: { id: string; targets: Array<{ status: string }> } };
    assert.equal(post.targets[0].status, 'scheduled');

    // Reject removed Reddit schedule attempt cleanly
    const redditBlock = await req('/api/posts', {
      method: 'POST',
      body: JSON.stringify({
        workspaceId: 'ws_moral_coalition',
        title: 'Blocked Reddit',
        baseContent: 'Should reject',
        mode: 'schedule',
        scheduledLocalIso: '2026-12-31T10:00',
        scheduledTimezone: 'America/New_York',
        targets: [{ platform: 'reddit', accountId: null }],
      }),
    });
    assert.equal(redditBlock.status, 400);

    // 7. Drag-and-drop reschedule
    const resch = await req(`/api/posts/${post.id}/reschedule`, {
      method: 'POST',
      body: JSON.stringify({ scheduledLocalIso: '2027-01-02T14:30', scheduledTimezone: 'America/New_York' }),
    });
    assert.equal(resch.status, 200);

    // 8. Bulk CSV import validates rows (valid Bluesky passes, invalid IG text-only skipped!)
    const bulkRes = await req('/api/posts/bulk', {
      method: 'POST',
      body: JSON.stringify({
        workspaceId: 'ws_moral_coalition',
        items: [
          { title: 'Bulk 1', content: 'Hello', scheduledLocalIso: '2027-01-05T11:00', platforms: ['bluesky'] },
          { title: 'Bad IG', content: 'Text only cannot post to IG', scheduledLocalIso: '2027-01-05T12:00', platforms: ['instagram'] },
        ],
      }),
    });
    assert.equal(bulkRes.status, 200);
    const bulkJson = (await bulkRes.json()) as { createdCount: number; errors: Array<{ row: number }> };
    assert.equal(bulkJson.createdCount, 1);
    assert.equal(bulkJson.errors.length, 1);

    // 8b. Rescheduling or manually retrying an already published post/target must be rejected cleanly (no duplicates!)
    db.run(`UPDATE post_targets SET status = 'published' WHERE post_id = ?`, post.id);
    const pubTarget = db.get<{ id: string }>('SELECT id FROM post_targets WHERE post_id = ? LIMIT 1', post.id)!;
    const badResch = await req(`/api/posts/${post.id}/reschedule`, {
      method: 'POST',
      body: JSON.stringify({ scheduledLocalIso: '2027-01-09T14:30', scheduledTimezone: 'America/New_York' }),
    });
    assert.equal(badResch.status, 400);
    const badRetry = await req(`/api/targets/${pubTarget.id}/retry`, { method: 'POST' });
    assert.equal(badRetry.status, 409);

    // 8c. Deleting a media asset referenced by an active recurring series must be blocked (409)
    db.run(
      `INSERT INTO media_assets (id, workspace_id, filename_orig, storage_key, mime_type, kind, size_bytes, sha256, created_at)
       VALUES ('med_rec_lock', 'ws_moral_coalition', 'rec.png', 'rec.png', 'image/png', 'image', 12, 'cafebabe', ?)`,
      new Date().toISOString()
    );
    db.run(
      `INSERT INTO recurrence_rules (id, workspace_id, name, frequency, time_of_day, timezone, starts_on, active, template_payload_json, created_at, updated_at)
       VALUES ('rec_lock', 'ws_moral_coalition', 'Series', 'daily', '09:00', 'America/New_York', '2027-02-01', 1, ?, ?, ?)`,
      JSON.stringify({ mediaIds: ['med_rec_lock'], targets: [{ platform: 'bluesky' }] }),
      new Date().toISOString(),
      new Date().toISOString()
    );
    const badDelMedia = await req('/api/media/med_rec_lock', { method: 'DELETE' });
    assert.equal(badDelMedia.status, 409);

    // 9. Exports: JSON excludes secrets & CSV neutralizes formula injection
    const jsonExp = await (await req('/api/exports/workspace.json?workspaceId=ws_moral_coalition')).json();
    assert.ok(!JSON.stringify(jsonExp).includes('access_token_enc'));
    const csvExp = await (await req('/api/exports/posts.csv?workspaceId=ws_moral_coalition')).text();
    assert.ok(csvExp.includes(`"'=HYPERLINK`), 'CSV formula injection must be neutralized with leading quote');

    // 10. Hot SQLite backup snapshot works while server is live
    const snapRes = await req('/api/backups/snapshot', { method: 'POST' });
    assert.equal(snapRes.status, 201);
    const { snapshot } = (await snapRes.json()) as { snapshot: { filename: string; sizeBytes: number } };
    assert.ok(snapshot.sizeBytes > 4096);

    // 11. Security headers present
    const health = await req('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(health.headers.get('x-frame-options'), 'DENY');

    // 12. Pass 4: Static /brand/* assets served with non-immutable cache (not 1y immutable)
    const brandRes = await fetch(`${base}/brand/tmc-logo.webp`);
    assert.equal(brandRes.status, 200);
    assert.equal(brandRes.headers.get('content-type'), 'image/webp');
    assert.equal(brandRes.headers.get('cache-control'), 'public, max-age=86400');

    // 13. Pass 4: Recurring series rejects empty targets and removed platforms
    const badRecEmpty = await req('/api/recurrences', {
      method: 'POST',
      body: JSON.stringify({
        workspaceId: 'ws_moral_coalition',
        name: 'Empty Series',
        frequency: 'weekly',
        timeOfDay: '09:00',
        startsOn: '2026-12-31',
        templatePayload: { title: 'Hi', baseContent: 'Test', targets: [] },
      }),
    });
    assert.equal(badRecEmpty.status, 400);

    const badRecReddit = await req('/api/recurrences', {
      method: 'POST',
      body: JSON.stringify({
        workspaceId: 'ws_moral_coalition',
        name: 'Reddit Series',
        frequency: 'weekly',
        timeOfDay: '09:00',
        startsOn: '2026-12-31',
        templatePayload: { title: 'Hi', baseContent: 'Test', targets: [{ platform: 'reddit', accountId: null }] },
      }),
    });
    assert.equal(badRecReddit.status, 400);

    // 14. Pass 4: PATCH draft -> schedule without omitting target status transition
    const draftRes = await req('/api/posts', {
      method: 'POST',
      body: JSON.stringify({
        workspaceId: 'ws_moral_coalition',
        title: 'Draft to Schedule',
        baseContent: 'Transition test',
        mode: 'draft',
        targets: [{ platform: 'bluesky', accountId: null }],
      }),
    });
    assert.equal(draftRes.status, 201);
    const { post: draftPost } = (await draftRes.json()) as { post: { id: string } };
    const promotedRes = await req(`/api/posts/${draftPost.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        mode: 'schedule',
        scheduledLocalIso: '2027-01-10T10:00',
        scheduledTimezone: 'America/New_York',
      }),
    });
    assert.equal(promotedRes.status, 200);
    const { post: promotedPost } = (await promotedRes.json()) as { post: { status: string; targets: Array<{ status: string }> } };
    assert.equal(promotedPost.status, 'scheduled');
    assert.equal(promotedPost.targets[0].status, 'scheduled');

    // 15. Pass 4: Out-of-bounds byte-range media request returns 416 Range Not Satisfiable
    const testMediaPath = path.join(config.mediaDir, 'tiny.png');
    fs.mkdirSync(config.mediaDir, { recursive: true });
    fs.writeFileSync(testMediaPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]));
    db.run(
      `INSERT INTO media_assets (id, workspace_id, filename_orig, storage_key, mime_type, kind, size_bytes, sha256, created_at)
       VALUES ('med_range_test', 'ws_moral_coalition', 'tiny.png', 'tiny.png', 'image/png', 'image', 12, 'deadbeef', ?)`,
      new Date().toISOString()
    );
    const exp = Math.floor(Date.now() / 1000) + 300;
    const sig = signMediaAccess('med_range_test', exp, config.mediaSigningSecret);
    const rangeRes = await fetch(`${base}/api/media/public/med_range_test?exp=${exp}&sig=${sig}`, {
      headers: { Range: 'bytes=9999-' },
    });
    assert.equal(rangeRes.status, 416);
    assert.equal(rangeRes.headers.get('content-range'), 'bytes */12');

    // 16. Pass 4: Analytics timeSeries buckets late-evening EST post in workspace timezone, not UTC
    const todayIso = new Date().toISOString().slice(0, 10);
    const pubUtc = new Date(`${todayIso}T02:00:00Z`);
    const prevDate = new Date(pubUtc.getTime() - 24 * 3600_000).toISOString().slice(0, 10);
    db.run(
      `INSERT INTO social_accounts (id, workspace_id, platform, account_type, external_id, handle, display_name, status, created_at, updated_at)
       VALUES ('acc_tz_test', 'ws_moral_coalition', 'bluesky', 'profile', 'did:plc:tz', 'tz.bsky.social', 'TZ Test', 'connected', ?, ?)`,
      todayIso,
      todayIso
    );
    db.run(
      `INSERT INTO analytics_snapshots (id, workspace_id, account_id, platform, remote_post_id, metric_date, published_at_utc, likes, captured_at_utc)
       VALUES ('anl_tz_1', 'ws_moral_coalition', 'acc_tz_test', 'bluesky', 'at://tz/1', ?, ?, 10, ?)`,
      todayIso,
      pubUtc.toISOString(),
      new Date().toISOString()
    );
    const summary = computeWorkspaceAnalytics(db, 'ws_moral_coalition', 30);
    assert.ok(summary.timeSeries.some((pt) => pt.date === prevDate), `Expected bucket ${prevDate}, got ${JSON.stringify(summary.timeSeries)}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Local desktop mode disables sign-in only on loopback dev and blocks it in production', async () => {
  assert.throws(
    () => loadConfig({ NODE_ENV: 'production', DISABLE_AUTH: 'true', ENCRYPTION_KEY: 'a'.repeat(32), SESSION_SECRET: 'b'.repeat(32), MEDIA_SIGNING_SECRET: 'c'.repeat(32) }),
    /DISABLE_AUTH/
  );
  assert.throws(
    () => loadConfig({ NODE_ENV: 'development', HOST: '0.0.0.0', DISABLE_AUTH: 'true' }),
    /DISABLE_AUTH/
  );

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmc-local-'));
  const config = loadConfig({
    NODE_ENV: 'development',
    HOST: '127.0.0.1',
    DISABLE_AUTH: 'true',
    DATA_DIR: tmpDir,
    DB_PATH: path.join(tmpDir, 'local.sqlite'),
    MEDIA_DIR: path.join(tmpDir, 'media'),
    BACKUP_DIR: path.join(tmpDir, 'backups'),
    COOKIE_SECURE: 'false',
    SCHEDULER_ENABLED: 'false',
  });
  const db = new Db(config.dbPath);
  const scheduler = new Scheduler(db, config);
  const server = createAppServer(db, config, scheduler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;
  try {
    const status = (await (await fetch(`${base}/api/auth/status`)).json()) as {
      authenticated: boolean;
      authDisabled: boolean;
    };
    assert.equal(status.authenticated, true);
    assert.equal(status.authDisabled, true);

    const wsRes = await fetch(`${base}/api/workspaces`);
    assert.equal(wsRes.status, 200);

    // Cross-site CSRF must STILL be blocked even in no-sign-in local desktop mode!
    const csrfRes = await fetch(`${base}/api/posts`, {
      method: 'POST',
      headers: { Origin: 'https://evil.example.com', 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(csrfRes.status, 403);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
