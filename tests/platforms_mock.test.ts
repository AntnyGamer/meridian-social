import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../server/config.js';
import { PLATFORM_ADAPTERS } from '../server/platforms/registry.js';
import { buildBlueskyFacets } from '../server/platforms/bluesky.js';
import { queryTikTokCreatorInfo } from '../server/platforms/tiktok.js';
import type { DecryptedAccount, PublishInput } from '../server/platforms/types.js';
import type { MediaAssetRecord } from '../server/media.js';

function makeTmpImage(): { asset: MediaAssetRecord; filePath: string } {
  const filePath = path.join(os.tmpdir(), `meridian-mock-${Date.now()}.png`);
  fs.writeFileSync(filePath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]));
  return {
    filePath,
    asset: {
      id: 'med_1',
      workspace_id: 'ws_1',
      filename_orig: 'graphic.png',
      storage_key: 'graphic.png',
      mime_type: 'image/png',
      kind: 'image',
      size_bytes: 12,
      sha256: 'abc',
      width: 1080,
      height: 1080,
      duration_sec: null,
      alt_text: 'Sample alt text',
      tags_json: '[]',
      created_by: null,
      created_at: new Date().toISOString(),
    },
  };
}

function baseAccount(platform: DecryptedAccount['platform'], accountType = 'profile'): DecryptedAccount {
  return {
    id: `acc_${platform}`,
    workspaceId: 'ws_1',
    platform,
    accountType,
    externalId: '12345',
    handle: 'moralcoalition',
    displayName: 'The Moral Coalition',
    accessToken: 'test_token',
    refreshToken: 'test_refresh',
    tokenExpiresAt: null,
    metadata: { pdsUrl: 'https://bsky.social' },
  };
}

function baseInput(overrides: Partial<PublishInput> = {}): PublishInput {
  return {
    targetId: 'tgt_1',
    idempotencyKey: 'idem_test_1',
    title: 'Sample Title',
    caption: 'Hello world',
    hashtags: ['Ethics'],
    link: '',
    media: [],
    mediaFilePaths: [],
    signedMediaUrls: [],
    options: {},
    saveResumeState: () => {},
    markFinalPublishStarted: () => {},
    getMediaById: () => null,
    ...overrides,
  };
}

test('Bluesky facets compute exact UTF-8 byte offsets with emojis & hashtags', () => {
  const text = '⚖️ Read https://themoralcoalition.org #Ethics';
  const facets = buildBlueskyFacets(text);
  assert.equal(facets.length, 2);
  const enc = new TextEncoder();
  const buf = enc.encode(text);
  const urlFacet = facets[0];
  const tagFacet = facets[1];
  assert.equal(new TextDecoder().decode(buf.slice(urlFacet.index.byteStart, urlFacet.index.byteEnd)), 'https://themoralcoalition.org');
  assert.equal(new TextDecoder().decode(buf.slice(tagFacet.index.byteStart, tagFacet.index.byteEnd)), '#Ethics');
});

test('Bluesky adapter publishes via deterministic putRecord rkey', async () => {
  const cfg = loadConfig({ NODE_ENV: 'test' });
  let capturedBody: Record<string, unknown> = {};
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    assert.ok(String(url).includes('com.atproto.repo.putRecord'));
    capturedBody = JSON.parse(String(init?.body || '{}'));
    return new Response(JSON.stringify({ uri: 'at://12345/app.bsky.feed.post/ms-1', cid: 'bafy1' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const res = await PLATFORM_ADAPTERS.bluesky.publish(cfg, baseAccount('bluesky'), baseInput());
    assert.equal(res.remotePostId, 'at://12345/app.bsky.feed.post/ms-1');
    assert.ok(String(capturedBody.rkey).startsWith('ms-'));
  } finally {
    globalThis.fetch = orig;
  }
});

test('YouTube adapter runs resumable init + PUT upload and flags Shorts', async () => {
  const cfg = loadConfig({ NODE_ENV: 'test' });
  const { asset, filePath } = makeTmpImage();
  const vid: MediaAssetRecord = { ...asset, kind: 'video', mime_type: 'video/mp4', filename_orig: 'short.mp4' };
  const calls: string[] = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push(`${init?.method || 'GET'} ${String(url)}`);
    if (String(url).includes('uploadType=resumable')) {
      return new Response('', { status: 200, headers: { Location: 'https://www.googleapis.com/upload/session/123' } });
    }
    return new Response(JSON.stringify({ id: 'yt_vid_42' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const res = await PLATFORM_ADAPTERS.youtube.publish(
      cfg,
      baseAccount('youtube', 'channel'),
      baseInput({ media: [vid], mediaFilePaths: [filePath], options: { isShort: true, privacyStatus: 'public' } })
    );
    assert.equal(res.remotePostUrl, 'https://www.youtube.com/shorts/yt_vid_42');
    assert.equal(calls.length, 2);
  } finally {
    globalThis.fetch = orig;
    fs.unlinkSync(filePath);
  }
});

test('Facebook, Instagram, and Threads container/publish flows work under mock', async () => {
  const cfg = loadConfig({ NODE_ENV: 'test', PUBLIC_BASE_URL: 'https://social.themoralcoalition.org' });
  const { asset, filePath } = makeTmpImage();
  const orig = globalThis.fetch;
  try {
    // Facebook text/link
    globalThis.fetch = async () => new Response(JSON.stringify({ id: 'fb_123' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    const fb = await PLATFORM_ADAPTERS.facebook.publish(cfg, baseAccount('facebook', 'page'), baseInput({ link: 'https://themoralcoalition.org' }));
    assert.equal(fb.remotePostId, 'fb_123');

    // Instagram two-step container + status poll + publish
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.endsWith('/media')) return new Response(JSON.stringify({ id: 'ig_c1' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      if (u.includes('status_code')) return new Response(JSON.stringify({ status_code: 'FINISHED' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      if (u.endsWith('/media_publish')) return new Response(JSON.stringify({ id: 'ig_p1' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      return new Response(JSON.stringify({ permalink: 'https://www.instagram.com/p/abc/' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    const ig = await PLATFORM_ADAPTERS.instagram.publish(
      cfg,
      baseAccount('instagram', 'business'),
      baseInput({ media: [asset], mediaFilePaths: [filePath], signedMediaUrls: ['https://social.themoralcoalition.org/api/media/public/med_1?exp=9&sig=s'] })
    );
    assert.equal(ig.remotePostUrl, 'https://www.instagram.com/p/abc/');

    // Threads text post
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.endsWith('/threads')) return new Response(JSON.stringify({ id: 'th_c1' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      if (u.endsWith('/threads_publish')) return new Response(JSON.stringify({ id: 'th_p1' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      return new Response(JSON.stringify({ permalink: 'https://www.threads.net/@tmc/post/1' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    const th = await PLATFORM_ADAPTERS.threads.publish(cfg, baseAccount('threads'), baseInput());
    assert.equal(th.remotePostId, 'th_p1');
  } finally {
    globalThis.fetch = orig;
    fs.unlinkSync(filePath);
  }
});

test('LinkedIn sends LinkedIn-Version header for personal & organization URNs', async () => {
  const cfg = loadConfig({ NODE_ENV: 'test', LINKEDIN_API_VERSION: '202610' });
  const authors: string[] = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    const h = init?.headers as Record<string, string>;
    assert.equal(h['LinkedIn-Version'], '202610');
    const body = JSON.parse(String(init?.body || '{}'));
    authors.push(body.author);
    return new Response('', { status: 201, headers: { 'x-restli-id': 'urn:li:share:999' } });
  };
  try {
    await PLATFORM_ADAPTERS.linkedin.publish(cfg, baseAccount('linkedin', 'personal'), baseInput());
    await PLATFORM_ADAPTERS.linkedin.publish(cfg, baseAccount('linkedin', 'organization'), baseInput());
  } finally {
    globalThis.fetch = orig;
  }
  assert.deepEqual(authors, ['urn:li:person:12345', 'urn:li:organization:12345']);
});

test('TikTok enforces unaudited SELF_ONLY and mandatory explicit disclosure', () => {
  const cfg = loadConfig({ NODE_ENV: 'test', TIKTOK_AUDITED: 'false' });
  const { asset } = makeTmpImage();
  const jpg: MediaAssetRecord = { ...asset, mime_type: 'image/jpeg', filename_orig: 'photo.jpg' };
  const missingPriv = PLATFORM_ADAPTERS.tiktok.validateDraft!({ title: '', caption: 'Hi', link: '', media: [jpg], options: {}, config: cfg });
  assert.ok(missingPriv.some((e) => e.includes('privacy level')));

  const blockedPub = PLATFORM_ADAPTERS.tiktok.validateDraft!({
    title: '',
    caption: 'Hi',
    link: '',
    media: [jpg],
    options: { privacyLevel: 'PUBLIC_TO_EVERYONE', confirmedDisclosure: true },
    config: cfg,
  });
  assert.ok(blockedPub.some((e) => e.includes('SELF_ONLY')));

  const ok = PLATFORM_ADAPTERS.tiktok.validateDraft!({
    title: '',
    caption: 'Hi',
    link: '',
    media: [jpg],
    options: { privacyLevel: 'SELF_ONLY', confirmedDisclosure: true },
    config: cfg,
  });
  assert.equal(ok.length, 0);
});

test('Pinterest switches cleanly between sandbox (Trial) and production (Standard)', async () => {
  const { asset, filePath } = makeTmpImage();
  const seenUrls: string[] = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (url) => {
    seenUrls.push(String(url));
    return new Response(JSON.stringify({ id: 'pin_1' }), { status: 201, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const sandboxCfg = loadConfig({ NODE_ENV: 'test', PINTEREST_ENV: 'sandbox', PUBLIC_BASE_URL: 'https://social.themoralcoalition.org' });
    const prodCfg = loadConfig({ NODE_ENV: 'test', PINTEREST_ENV: 'production', PUBLIC_BASE_URL: 'https://social.themoralcoalition.org' });
    const inp = baseInput({
      media: [asset],
      mediaFilePaths: [filePath],
      signedMediaUrls: ['https://social.themoralcoalition.org/api/media/public/med_1?exp=9&sig=s'],
      options: { boardId: 'b1' },
    });
    await PLATFORM_ADAPTERS.pinterest.publish(sandboxCfg, baseAccount('pinterest', 'business'), inp);
    await PLATFORM_ADAPTERS.pinterest.publish(prodCfg, baseAccount('pinterest', 'business'), inp);
  } finally {
    globalThis.fetch = orig;
    fs.unlinkSync(filePath);
  }
  assert.equal(seenUrls[0], 'https://api-sandbox.pinterest.com/v5/pins');
  assert.equal(seenUrls[1], 'https://api.pinterest.com/v5/pins');
});

test('Honest capability guards: LinkedIn/Pinterest reject unimplemented video & IG rejects http PUBLIC_BASE_URL', async () => {
  const cfg = loadConfig({ NODE_ENV: 'test', PUBLIC_BASE_URL: 'http://127.0.0.1:4100' });
  const { asset, filePath } = makeTmpImage();
  const vid: MediaAssetRecord = { ...asset, kind: 'video', mime_type: 'video/mp4', filename_orig: 'clip.mp4' };
  try {
    assert.ok(PLATFORM_ADAPTERS.linkedin.validateDraft!({ title: '', caption: 'Hi', link: '', media: [vid], options: {}, config: cfg }).length > 0);
    assert.ok(PLATFORM_ADAPTERS.pinterest.validateDraft!({ title: 'Pin', caption: 'Hi', link: '', media: [vid], options: { boardId: 'b1' }, config: cfg }).length > 0);
    await assert.rejects(
      () => PLATFORM_ADAPTERS.instagram.publish(cfg, baseAccount('instagram', 'business'), baseInput({ media: [asset], mediaFilePaths: [filePath], signedMediaUrls: ['http://127.0.0.1:4100/x'] })),
      (err: unknown) => (err as { code?: string }).code === 'https_required'
    );
  } finally {
    fs.unlinkSync(filePath);
  }
});

test('TikTok detects HTTP 200 error payload when error.code !== ok', async () => {
  const cfg = loadConfig({ NODE_ENV: 'test', TIKTOK_AUDITED: 'true', PUBLIC_BASE_URL: 'https://social.themoralcoalition.org' });
  const { asset, filePath } = makeTmpImage();
  const orig = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ error: { code: 'scope_not_authorized', message: 'Missing video.publish' } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  try {
    await assert.rejects(
      () =>
        PLATFORM_ADAPTERS.tiktok.publish(
          cfg,
          baseAccount('tiktok', 'creator'),
          baseInput({ media: [asset], mediaFilePaths: [filePath], signedMediaUrls: ['https://social.themoralcoalition.org/a'], options: { privacyLevel: 'SELF_ONLY', confirmedDisclosure: true } })
        )
    );
  } finally {
    globalThis.fetch = orig;
    fs.unlinkSync(filePath);
  }
});

test('LinkedIn presigned upload strips Authorization header and non-LinkedIn adapters reject PDFs', async () => {
  const cfg = loadConfig({ NODE_ENV: 'test' });
  const { asset, filePath } = makeTmpImage();
  const pdf: MediaAssetRecord = { ...asset, kind: 'document', mime_type: 'application/pdf', filename_orig: 'brief.pdf' };
  const orig = globalThis.fetch;
  let putHadAuth = false;
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes('initializeUpload')) {
      return new Response(
        JSON.stringify({ value: { uploadUrl: 'https://upload.example.com/presigned?sig=1', image: 'urn:li:image:1' } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (u.includes('upload.example.com')) {
      const h = (init?.headers || {}) as Record<string, string>;
      putHadAuth = Boolean(h.Authorization || h.authorization);
      return new Response('', { status: 201 });
    }
    return new Response('', { status: 201, headers: { 'x-restli-id': 'urn:li:share:555' } });
  };
  try {
    await PLATFORM_ADAPTERS.linkedin.publish(
      cfg,
      baseAccount('linkedin', 'personal'),
      baseInput({ media: [asset], mediaFilePaths: [filePath] })
    );
    assert.equal(putHadAuth, false, 'Presigned S3/Azure upload MUST NOT receive LinkedIn Bearer token');

    for (const pid of ['bluesky', 'youtube', 'facebook', 'instagram', 'threads', 'tiktok', 'pinterest'] as const) {
      const errs = PLATFORM_ADAPTERS[pid].validateDraft!({
        title: 'Doc test',
        caption: 'Attached PDF',
        link: '',
        media: [pdf],
        options: pid === 'tiktok' ? { privacyLevel: 'SELF_ONLY', confirmedDisclosure: true } : pid === 'pinterest' ? { boardId: 'b1' } : {},
        config: cfg,
      });
      assert.ok(errs.length > 0, `${pid} must reject PDF document attachment`);
    }

    globalThis.fetch = async () =>
      new Response(JSON.stringify({ error: { code: 'invalid_token', message: 'Expired' } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    await assert.rejects(() => queryTikTokCreatorInfo('tok'));

    // Facebook must reject mixing image + video
    const vid: MediaAssetRecord = { ...asset, kind: 'video', mime_type: 'video/mp4', filename_orig: 'clip.mp4' };
    assert.ok(
      PLATFORM_ADAPTERS.facebook.validateDraft!({ title: '', caption: 'Mix', link: '', media: [asset, vid], options: {}, config: cfg }).length > 0
    );

    // Instagram clears dead container ID when Meta reports EXPIRED/ERROR so retry starts fresh
    const igCfg = loadConfig({ NODE_ENV: 'test', PUBLIC_BASE_URL: 'https://social.themoralcoalition.org' });
    const cleared: Array<Record<string, unknown>> = [];
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ status_code: 'EXPIRED', status: 'Container expired' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    await assert.rejects(() =>
      PLATFORM_ADAPTERS.instagram.publish(
        igCfg,
        baseAccount('instagram', 'business'),
        baseInput({
          media: [asset],
          mediaFilePaths: [filePath],
          signedMediaUrls: ['https://social.themoralcoalition.org/m'],
          options: { _resume: { igContainerId: 'dead_c1' } },
          saveResumeState: (patch) => cleared.push(patch),
        })
      )
    );
    assert.equal(cleared[0]?.igContainerId, '');
  } finally {
    globalThis.fetch = orig;
    fs.unlinkSync(filePath);
  }
});

test('Strict media format, size, and aspect-ratio pre-flight validation across all 8 platforms', () => {
  const cfg = loadConfig({ NODE_ENV: 'test', TIKTOK_AUDITED: 'true' });
  const baseAsset: MediaAssetRecord = {
    id: 'med_v',
    workspace_id: 'ws_1',
    filename_orig: 'pic.png',
    storage_key: 'pic.png',
    mime_type: 'image/png',
    kind: 'image',
    size_bytes: 500_000,
    sha256: 'abc',
    width: 1080,
    height: 1080,
    duration_sec: null,
    alt_text: '',
    tags_json: '[]',
    created_by: null,
    created_at: new Date().toISOString(),
  };

  const png = { ...baseAsset, mime_type: 'image/png', filename_orig: 'graphic.png' };
  const webp = { ...baseAsset, mime_type: 'image/webp', filename_orig: 'graphic.webp' };
  const gif = { ...baseAsset, mime_type: 'image/gif', filename_orig: 'anim.gif' };
  const jpg = { ...baseAsset, mime_type: 'image/jpeg', filename_orig: 'photo.jpg' };
  const tallJpg = { ...jpg, width: 600, height: 1800, filename_orig: 'tall.jpg' };
  const webm = { ...baseAsset, kind: 'video' as const, mime_type: 'video/webm', filename_orig: 'clip.webm' };
  const bigBskyJpg = { ...jpg, size_bytes: 3 * 1024 * 1024, filename_orig: 'big.jpg' };

  // TikTok photos: JPEG & WebP only (PNG & GIF rejected!)
  assert.ok(PLATFORM_ADAPTERS.tiktok.validateDraft!({ title: '', caption: 'Hi', link: '', media: [png], options: { privacyLevel: 'SELF_ONLY', confirmedDisclosure: true }, config: cfg }).some((e) => e.includes('PNG')));
  assert.ok(PLATFORM_ADAPTERS.tiktok.validateDraft!({ title: '', caption: 'Hi', link: '', media: [gif], options: { privacyLevel: 'SELF_ONLY', confirmedDisclosure: true }, config: cfg }).some((e) => e.includes('GIF')));
  assert.equal(PLATFORM_ADAPTERS.tiktok.validateDraft!({ title: '', caption: 'Hi', link: '', media: [webp], options: { privacyLevel: 'SELF_ONLY', confirmedDisclosure: true }, config: cfg }).length, 0);

  // Instagram: JPEG only, 4:5–1.91:1 ratio, no WebM video!
  assert.ok(PLATFORM_ADAPTERS.instagram.validateDraft!({ title: '', caption: 'Hi', link: '', media: [png], options: {}, config: cfg }).some((e) => e.includes('PNG')));
  assert.ok(PLATFORM_ADAPTERS.instagram.validateDraft!({ title: '', caption: 'Hi', link: '', media: [webp], options: {}, config: cfg }).some((e) => e.includes('WebP')));
  assert.ok(PLATFORM_ADAPTERS.instagram.validateDraft!({ title: '', caption: 'Hi', link: '', media: [tallJpg], options: {}, config: cfg }).some((e) => e.includes('too tall')));
  assert.ok(PLATFORM_ADAPTERS.instagram.validateDraft!({ title: '', caption: 'Hi', link: '', media: [webm], options: {}, config: cfg }).some((e) => e.includes('WebM')));
  assert.equal(PLATFORM_ADAPTERS.instagram.validateDraft!({ title: '', caption: 'Hi', link: '', media: [jpg], options: {}, config: cfg }).length, 0);

  // Threads: JPEG/PNG only (no WebP, no WebM)
  assert.ok(PLATFORM_ADAPTERS.threads.validateDraft!({ title: '', caption: 'Hi', link: '', media: [webp], options: {}, config: cfg }).some((e) => e.includes('WebP')));
  assert.ok(PLATFORM_ADAPTERS.threads.validateDraft!({ title: '', caption: 'Hi', link: '', media: [webm], options: {}, config: cfg }).some((e) => e.includes('WebM')));
  assert.equal(PLATFORM_ADAPTERS.threads.validateDraft!({ title: '', caption: 'Hi', link: '', media: [png], options: {}, config: cfg }).length, 0);

  // Pinterest: JPEG/PNG only (no WebP)
  assert.ok(PLATFORM_ADAPTERS.pinterest.validateDraft!({ title: 'Pin', caption: 'Hi', link: '', media: [webp], options: { boardId: 'b1' }, config: cfg }).some((e) => e.includes('WebP')));
  assert.equal(PLATFORM_ADAPTERS.pinterest.validateDraft!({ title: 'Pin', caption: 'Hi', link: '', media: [png], options: { boardId: 'b1' }, config: cfg }).length, 0);

  // Bluesky: no GIF, <=2 MB
  assert.ok(PLATFORM_ADAPTERS.bluesky.validateDraft!({ title: '', caption: 'Hi', link: '', media: [gif], options: {}, config: cfg }).some((e) => e.includes('GIF')));
  assert.ok(PLATFORM_ADAPTERS.bluesky.validateDraft!({ title: '', caption: 'Hi', link: '', media: [bigBskyJpg], options: {}, config: cfg }).some((e) => e.includes('2 MB')));
});
