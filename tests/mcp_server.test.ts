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
import { encryptSecret } from '../server/crypto.js';

test('MCP endpoint enforces API key auth, lists 8 tools, blocks invalid TikTok PNG, and creates/deletes posts', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmc-mcp-'));
  const apiKey = 'tmc-mcp-test-key-0123456789abcdef';

  // 1. Disabled (503) when MCP_API_KEY is missing
  const offCfg = loadConfig({ NODE_ENV: 'test', DATA_DIR: tmpDir, DB_PATH: path.join(tmpDir, 'off.sqlite'), SCHEDULER_ENABLED: 'false' });
  const offDb = new Db(offCfg.dbPath);
  const offSrv = createAppServer(offDb, offCfg, new Scheduler(offDb, offCfg));
  await new Promise<void>((r) => offSrv.listen(0, '127.0.0.1', () => r()));
  const offRes = await fetch(`http://127.0.0.1:${(offSrv.address() as AddressInfo).port}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
  });
  assert.equal(offRes.status, 503);
  await new Promise<void>((r) => offSrv.close(() => r()));
  offDb.close();

  // 2. Enabled with API key
  const cfg = loadConfig({
    NODE_ENV: 'development',
    HOST: '127.0.0.1',
    DISABLE_AUTH: 'true',
    MCP_API_KEY: apiKey,
    DATA_DIR: tmpDir,
    DB_PATH: path.join(tmpDir, 'mcp.sqlite'),
    MEDIA_DIR: path.join(tmpDir, 'media'),
    BACKUP_DIR: path.join(tmpDir, 'backups'),
    SCHEDULER_ENABLED: 'false',
    COOKIE_SECURE: 'false',
  });
  const db = new Db(cfg.dbPath);
  const scheduler = new Scheduler(db, cfg);
  const server = createAppServer(db, cfg, scheduler);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;

  const callRpc = async (body: Record<string, unknown>, token = apiKey) => {
    const res = await fetch(base, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json()) as { result?: { tools?: Array<{ name: string }>; content?: Array<{ text: string }>; isError?: boolean } } };
  };

  try {
    assert.equal((await callRpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, '')).status, 401);
    assert.equal((await callRpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, 'wrong-key')).status, 403);

    const init = await callRpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
    assert.equal(init.status, 200);

    const list = await callRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    assert.equal(list.json.result?.tools?.length, 8);

    // Seed an account with an encrypted token and confirm list_channels NEVER exposes tokens
    const now = new Date().toISOString();
    db.run(
      `INSERT INTO social_accounts (id, workspace_id, platform, account_type, external_id, handle, display_name, access_token_enc, status, created_at, updated_at)
       VALUES ('acc_m1', 'ws_moral_coalition', 'bluesky', 'profile', 'did:plc:1', 'tmc.bsky.social', 'TMC', ?, 'connected', ?, ?)`,
      encryptSecret('super_secret_token', cfg.encryptionKey, cfg.encryptionKeyId, 'acc_m1:bluesky'),
      now,
      now
    );
    const ch = await callRpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_channels', arguments: {} } });
    const chText = ch.json.result?.content?.[0]?.text || '';
    assert.ok(!chText.includes('access_token'));
    assert.ok(!chText.includes('super_secret_token'));

    // Seed a PNG and verify create_post blocks PNG on TikTok BEFORE scheduling
    db.run(
      `INSERT INTO media_assets (id, workspace_id, filename_orig, storage_key, mime_type, kind, size_bytes, sha256, width, height, created_at)
       VALUES ('med_png_m', 'ws_moral_coalition', 'slide.png', 'slide.png', 'image/png', 'image', 1024, 'h_mcp', 1080, 1080, ?)`,
      now
    );
    const badTt = await callRpc({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'create_post',
        arguments: {
          mode: 'schedule',
          caption: 'Hi TikTok',
          platforms: ['tiktok'],
          mediaIds: ['med_png_m'],
          scheduledLocalIso: '2027-01-10T10:00',
          platformOptions: { tiktok: { privacyLevel: 'SELF_ONLY', confirmedDisclosure: true } },
        },
      },
    });
    assert.equal(badTt.json.result?.isError, true);
    assert.ok((badTt.json.result?.content?.[0]?.text || '').includes('PNG'));

    // Valid Bluesky create -> reschedule -> list -> delete
    const good = await callRpc({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'create_post',
        arguments: {
          mode: 'schedule',
          title: 'Hello from ChatGPT',
          caption: 'Automated post test',
          platforms: ['bluesky'],
          scheduledLocalIso: '2027-01-10T10:00',
        },
      },
    });
    assert.equal(good.json.result?.isError, false);
    const created = JSON.parse(good.json.result!.content![0].text) as { postId: string };

    const moved = await callRpc({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'reschedule_post', arguments: { postId: created.postId, scheduledLocalIso: '2027-01-11T12:00' } },
    });
    assert.equal(moved.json.result?.isError, false);

    const del = await callRpc({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'delete_post', arguments: { postId: created.postId } },
    });
    assert.equal(del.json.result?.isError, false);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
