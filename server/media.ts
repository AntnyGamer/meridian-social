import fs from 'node:fs';
import crypto from 'node:crypto';
import type http from 'node:http';
import Busboy from 'busboy';
import type { AppConfig } from './config.js';
import type { Db } from './db.js';
import { generateId, signMediaAccess } from './crypto.js';
import { detectMediaByMagicBytes, safeResolveInside, sanitizeDisplayFilename } from './security.js';

export interface MediaAssetRecord {
  id: string;
  workspace_id: string;
  filename_orig: string;
  storage_key: string;
  mime_type: string;
  kind: 'image' | 'video' | 'document';
  size_bytes: number;
  sha256: string;
  width: number | null;
  height: number | null;
  duration_sec: number | null;
  alt_text: string;
  tags_json: string;
  created_by: string | null;
  created_at: string;
}

/**
 * Pure-JS dimension extractor for PNG, JPEG, GIF, and WebP (zero native C++ deps on ARM64!).
 */
export function parseImageDimensions(buf: Buffer, mimeType: string): { width: number; height: number } | null {
  try {
    if (mimeType === 'image/png' && buf.length >= 24) {
      // IHDR width & height at offset 16 and 20 (big-endian uint32)
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
    if (mimeType === 'image/gif' && buf.length >= 10) {
      return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
    }
    if (mimeType === 'image/jpeg') {
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) {
          i++;
          continue;
        }
        const marker = buf[i + 1];
        // Skip padding FF bytes
        if (marker === 0xff) {
          i++;
          continue;
        }
        // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
        if (
          (marker >= 0xc0 && marker <= 0xc3) ||
          (marker >= 0xc5 && marker <= 0xc7) ||
          (marker >= 0xc9 && marker <= 0xcb) ||
          (marker >= 0xcd && marker <= 0xcf)
        ) {
          const height = buf.readUInt16BE(i + 5);
          const width = buf.readUInt16BE(i + 7);
          return { width, height };
        }
        if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
          i += 2;
          continue;
        }
        const len = buf.readUInt16BE(i + 2);
        if (len < 2) break;
        i += 2 + len;
      }
    }
    if (mimeType === 'image/webp' && buf.length >= 30) {
      const chunk = buf.subarray(12, 16).toString('ascii');
      if (chunk === 'VP8X' && buf.length >= 30) {
        const width = 1 + buf.readUIntLE(24, 3);
        const height = 1 + buf.readUIntLE(27, 3);
        return { width, height };
      }
      if (chunk === 'VP8L' && buf.length >= 25) {
        const bits = buf.readUInt32LE(21);
        const width = (bits & 0x3fff) + 1;
        const height = ((bits >> 14) & 0x3fff) + 1;
        return { width, height };
      }
      if (chunk === 'VP8 ' && buf.length >= 30) {
        const width = buf.readUInt16LE(26) & 0x3fff;
        const height = buf.readUInt16LE(28) & 0x3fff;
        return { width, height };
      }
    }
  } catch {
    return null;
  }
  return null;
}

export interface UploadResult {
  asset: MediaAssetRecord;
  duplicate: boolean;
}

/**
 * Persists a validated buffer into the workspace media library with SHA-256 duplicate detection.
 * Reusable by HTTP multipart upload and unit tests.
 */
export function storeMediaFile(
  db: Db,
  config: AppConfig,
  params: {
    workspaceId: string;
    userId: string | null;
    tempFilePath: string;
    origFilename: string;
    sizeBytes: number;
    sha256: string;
    headerSample: Buffer;
    altText?: string;
    tags?: string[];
  }
): UploadResult {
  const detected = detectMediaByMagicBytes(params.headerSample, params.origFilename);
  if (!detected) {
    safeUnlink(params.tempFilePath);
    throw new Error(
      'Unsupported or unsafe file type. Allowed: JPEG, PNG, GIF, WebP, MP4, MOV, WebM, PDF. SVG and executable files are blocked.'
    );
  }

  // Check duplicate in this workspace by SHA-256 content hash
  const existing = db.get<MediaAssetRecord>(
    'SELECT * FROM media_assets WHERE workspace_id = ? AND sha256 = ?',
    params.workspaceId,
    params.sha256
  );
  if (existing) {
    safeUnlink(params.tempFilePath);
    return { asset: existing, duplicate: true };
  }

  fs.mkdirSync(config.mediaDir, { recursive: true });
  const id = generateId('med');
  const storageKey = `${params.workspaceId.replace(/[^a-zA-Z0-9_-]/g, '')}_${id}${detected.ext}`;
  const finalPath = safeResolveInside(config.mediaDir, storageKey);
  fs.renameSync(params.tempFilePath, finalPath);

  let width: number | null = null;
  let height: number | null = null;
  if (detected.kind === 'image') {
    const dims = parseImageDimensions(params.headerSample, detected.mimeType);
    if (dims) {
      width = dims.width;
      height = dims.height;
    }
  }

  const now = new Date().toISOString();
  const safeName = sanitizeDisplayFilename(params.origFilename);
  const tags = Array.isArray(params.tags)
    ? params.tags.map((t) => String(t).trim().slice(0, 40)).filter(Boolean).slice(0, 20)
    : [];

  try {
    db.run(
      `INSERT INTO media_assets
       (id, workspace_id, filename_orig, storage_key, mime_type, kind, size_bytes, sha256, width, height, duration_sec, alt_text, tags_json, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`,
      id,
      params.workspaceId,
      safeName,
      storageKey,
      detected.mimeType,
      detected.kind,
      params.sizeBytes,
      params.sha256,
      width,
      height,
      (params.altText || '').slice(0, 1000),
      JSON.stringify(tags),
      params.userId,
      now
    );
  } catch (err) {
    safeUnlink(finalPath);
    // Handle concurrent duplicate upload race cleanly
    const raceExisting = db.get<MediaAssetRecord>(
      'SELECT * FROM media_assets WHERE workspace_id = ? AND sha256 = ?',
      params.workspaceId,
      params.sha256
    );
    if (raceExisting) return { asset: raceExisting, duplicate: true };
    throw err;
  }

  const asset = db.get<MediaAssetRecord>('SELECT * FROM media_assets WHERE id = ?', id)!;
  return { asset, duplicate: false };
}

export function safeUnlink(filePath: string): void {
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // ignore cleanup error
  }
}

/**
 * Streams a multipart/form-data upload straight to disk while computing SHA-256 and sniffing headers.
 * Never buffers an entire video file in RAM (critical for staying light on Oracle Cloud ARM).
 */
export function handleMultipartUpload(
  req: http.IncomingMessage,
  db: Db,
  config: AppConfig,
  workspaceId: string,
  userId: string
): Promise<UploadResult[]> {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(config.mediaDir, { recursive: true });
    let busboy: ReturnType<typeof Busboy>;
    try {
      busboy = Busboy({
        headers: req.headers,
        limits: {
          fileSize: config.maxUploadBytes,
          files: 20,
          fields: 20,
        },
      });
    } catch {
      reject(new Error('Invalid multipart upload headers.'));
      return;
    }

    const filePromises: Array<Promise<UploadResult>> = [];
    const tempFiles: string[] = [];
    const activeWriteStreams: fs.WriteStream[] = [];
    let altText = '';
    let tagsRaw = '';
    let failed = false;
    let finished = false;

    const cleanupTempFiles = () => {
      for (const ws of activeWriteStreams) {
        if (!ws.destroyed) ws.destroy();
      }
      for (const tf of tempFiles) safeUnlink(tf);
    };

    const fail = (err: Error) => {
      if (failed) return;
      failed = true;
      cleanupTempFiles();
      reject(err);
    };

    req.on('aborted', () => {
      if (!finished) fail(new Error('Upload was aborted before finishing.'));
    });

    busboy.on('field', (name, val) => {
      if (name === 'altText') altText = String(val).slice(0, 1000);
      if (name === 'tags') tagsRaw = String(val).slice(0, 500);
    });

    busboy.on('file', (_fieldname, stream, info) => {
      const tempName = `.upload_${crypto.randomUUID()}.tmp`;
      const tempPath = safeResolveInside(config.mediaDir, tempName);
      tempFiles.push(tempPath);

      const writeStream = fs.createWriteStream(tempPath, { mode: 0o600 });
      activeWriteStreams.push(writeStream);
      const hash = crypto.createHash('sha256');
      const headerChunks: Buffer[] = [];
      let headerBytes = 0;
      const HEADER_MAX = 128 * 1024; // Enough to parse JPEG SOF markers safely
      let sizeBytes = 0;
      let truncated = false;

      const p = new Promise<UploadResult>((resFile, rejFile) => {
        stream.on('data', (chunk: Buffer) => {
          sizeBytes += chunk.length;
          hash.update(chunk);
          if (headerBytes < HEADER_MAX) {
            const need = HEADER_MAX - headerBytes;
            const slice = chunk.length > need ? chunk.subarray(0, need) : chunk;
            headerChunks.push(slice);
            headerBytes += slice.length;
          }
        });
        stream.on('limit', () => {
          truncated = true;
        });
        stream.on('error', (err) => {
          writeStream.destroy();
          safeUnlink(tempPath);
          rejFile(err);
        });
        writeStream.on('error', (err) => {
          safeUnlink(tempPath);
          rejFile(err);
        });
        writeStream.on('finish', () => {
          if (truncated) {
            safeUnlink(tempPath);
            rejFile(
              new Error(`File exceeds maximum upload size of ${Math.round(config.maxUploadBytes / 1024 / 1024)} MB.`)
            );
            return;
          }
          if (sizeBytes === 0) {
            safeUnlink(tempPath);
            rejFile(new Error('Uploaded file is empty.'));
            return;
          }
          try {
            const result = storeMediaFile(db, config, {
              workspaceId,
              userId,
              tempFilePath: tempPath,
              origFilename: info.filename || 'upload',
              sizeBytes,
              sha256: hash.digest('hex'),
              headerSample: Buffer.concat(headerChunks),
              altText,
              tags: tagsRaw
                ? tagsRaw
                    .split(',')
                    .map((s) => s.trim())
                    .filter(Boolean)
                : [],
            });
            resFile(result);
          } catch (err) {
            safeUnlink(tempPath);
            rejFile(err instanceof Error ? err : new Error('Failed to store file.'));
          }
        });
        stream.pipe(writeStream);
      });

      filePromises.push(p);
    });

    busboy.on('error', (err) => fail(err instanceof Error ? err : new Error('Upload failed.')));
    busboy.on('finish', () => {
      if (failed) return;
      if (filePromises.length === 0) {
        fail(new Error('No files received in upload request.'));
        return;
      }
      Promise.all(filePromises)
        .then((res) => {
          finished = true;
          resolve(res);
        })
        .catch((err) => fail(err instanceof Error ? err : new Error('Upload processing failed.')));
    });

    req.pipe(busboy);
  });
}

export function getMediaFilePath(config: AppConfig, asset: MediaAssetRecord): string {
  return safeResolveInside(config.mediaDir, asset.storage_key);
}

/**
 * Generates an expiring signed HTTPS URL so Meta (Instagram/Threads/FB), TikTok, or Pinterest
 * can pull media assets directly without making the whole Media Library public.
 */
export function buildSignedPublicMediaUrl(
  config: AppConfig,
  mediaId: string,
  ttlSec = 3600
): string {
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  const sig = signMediaAccess(mediaId, exp, config.mediaSigningSecret);
  return `${config.publicBaseUrl}/api/media/public/${encodeURIComponent(mediaId)}?exp=${exp}&sig=${encodeURIComponent(sig)}`;
}

export function serializeMediaAsset(asset: MediaAssetRecord): Record<string, unknown> {
  return {
    id: asset.id,
    workspaceId: asset.workspace_id,
    filename: asset.filename_orig,
    mimeType: asset.mime_type,
    kind: asset.kind,
    sizeBytes: asset.size_bytes,
    sha256: asset.sha256,
    width: asset.width,
    height: asset.height,
    durationSec: asset.duration_sec,
    altText: asset.alt_text,
    tags: JSON.parse(asset.tags_json || '[]'),
    url: `/api/media/${asset.id}/file`,
    createdAt: asset.created_at,
  };
}
