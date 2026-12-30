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

    // 6. Platforms endpoint hides policy-closed Reddit when unconfigured (automated-only UI)
    const platRes = (await (await req('/api/platforms')).json()) as { platforms: Array<{ id: string }> };
    assert.ok(!platRes.platforms.some((p) => p.id === 'reddit'), 'Unconfigured Reddit must stay hidden from auto-publish UI');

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

    // Reject unconfigured Reddit schedule attempt cleanly (no manual handoff!)
    const redditBlock = await req('/api/posts', {
      method: 'POST',
      body: JSON.stringify({
        workspaceId: 'ws_moral_coalition',
        title: 'Blocked Reddit',
        baseContent: 'Should reject',
        mode: 'schedule',
        scheduledLocalIso: '2026-12-31T10:00',
        scheduledTimezone: 'America/New_York',
        targets: [{ platform: 'reddit', accountId: null, platformOptions: { subreddit: 'ethics', postType: 'self' } }],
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

    // 8b. Rescheduling an already published post must be rejected cleanly
    db.run(`UPDATE post_targets SET status = 'published' WHERE post_id = ?`, post.id);
    const badResch = await req(`/api/posts/${post.id}/reschedule`, {
      method: 'POST',
      body: JSON.stringify({ scheduledLocalIso: '2027-01-09T14:30', scheduledTimezone: 'America/New_York' }),
    });
    assert.equal(badResch.status, 400);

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
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
