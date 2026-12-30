import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { loadConfig } from '../server/config.js';
import { Db, seedDefaultWorkspaces } from '../server/db.js';
import { parseImageDimensions, storeMediaFile } from '../server/media.js';

function makeMinimalPng(width: number, height: number): Buffer {
  const buf = Buffer.alloc(32);
  // PNG signature
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  // IHDR length & type
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

test('Pure-JS image parser extracts PNG and GIF dimensions', () => {
  const png = makeMinimalPng(1200, 630);
  assert.deepEqual(parseImageDimensions(png, 'image/png'), { width: 1200, height: 630 });

  const gif = Buffer.alloc(10);
  gif.write('GIF89a', 0, 'ascii');
  gif.writeUInt16LE(320, 6);
  gif.writeUInt16LE(240, 8);
  assert.deepEqual(parseImageDimensions(gif, 'image/gif'), { width: 320, height: 240 });
});

test('Media library detects SHA-256 duplicates per workspace and blocks SVG', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'meridian-media-'));
  const cfg = loadConfig({ NODE_ENV: 'test', DATA_DIR: tmpDir, MEDIA_DIR: path.join(tmpDir, 'media') });
  const db = new Db(':memory:');
  seedDefaultWorkspaces(db);

  try {
    const png = makeMinimalPng(800, 800);
    const hash = crypto.createHash('sha256').update(png).digest('hex');

    const t1 = path.join(tmpDir, 'u1.tmp');
    fs.writeFileSync(t1, png);
    const first = storeMediaFile(db, cfg, {
      workspaceId: 'ws_moral_coalition',
      userId: null,
      tempFilePath: t1,
      origFilename: 'campaign.png',
      sizeBytes: png.length,
      sha256: hash,
      headerSample: png,
    });
    assert.equal(first.duplicate, false);
    assert.equal(first.asset.width, 800);

    // Same bytes uploaded again with different filename -> duplicate reused!
    const t2 = path.join(tmpDir, 'u2.tmp');
    fs.writeFileSync(t2, png);
    const dup = storeMediaFile(db, cfg, {
      workspaceId: 'ws_moral_coalition',
      userId: null,
      tempFilePath: t2,
      origFilename: 'copy-of-campaign.png',
      sizeBytes: png.length,
      sha256: hash,
      headerSample: png,
    });
    assert.equal(dup.duplicate, true);
    assert.equal(dup.asset.id, first.asset.id);
    assert.equal(fs.existsSync(t2), false, 'Duplicate temp file must be cleaned up');

    // Malicious SVG renamed to .jpg must be rejected
    const t3 = path.join(tmpDir, 'evil.tmp');
    const svg = Buffer.from('<svg onload="alert(1)"></svg>');
    fs.writeFileSync(t3, svg);
    assert.throws(() =>
      storeMediaFile(db, cfg, {
        workspaceId: 'ws_moral_coalition',
        userId: null,
        tempFilePath: t3,
        origFilename: 'photo.jpg',
        sizeBytes: svg.length,
        sha256: 'evilhash',
        headerSample: svg,
      })
    );
    assert.equal(fs.existsSync(t3), false, 'Rejected temp file must be deleted');
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
