import fs from 'node:fs';
import path from 'node:path';
import type { AppConfig } from './config.js';
import type { Db } from './db.js';
import { safeResolveInside } from './security.js';

function csvEscape(value: unknown): string {
  const str = value === null || value === undefined ? '' : String(value);
  // Protect spreadsheet users against CSV formula injection (=, +, -, @, tab, CR)
  const neutralized = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\n\r]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

export function exportWorkspaceJson(db: Db, workspaceId: string): Record<string, unknown> {
  const workspace = db.get('SELECT id, slug, name, description, accent_color, timezone, x_monthly_budget_cents, created_at, updated_at FROM workspaces WHERE id = ?', workspaceId);
  if (!workspace) throw new Error('Workspace not found.');

  // Intentionally NEVER export encrypted tokens/credentials into portable workspace JSON exports!
  const accounts = db.all(
    `SELECT id, platform, account_type, external_id, handle, display_name, status, scopes, metadata_json, last_synced_at, created_at
     FROM social_accounts WHERE workspace_id = ?`,
    workspaceId
  );
  const posts = db.all('SELECT * FROM posts WHERE workspace_id = ? ORDER BY created_at DESC', workspaceId);
  const targets = db.all(
    `SELECT id, post_id, account_id, platform, account_type, caption_override, title_override, hashtags_override_json,
            link_override, media_ids_override_json, platform_options_json, status, scheduled_at_utc,
            remote_post_id, remote_post_url, published_at_utc, last_error_code, last_error_message
     FROM post_targets WHERE workspace_id = ? ORDER BY created_at DESC`,
    workspaceId
  );
  const templates = db.all('SELECT * FROM post_templates WHERE workspace_id = ? ORDER BY created_at DESC', workspaceId);
  const recurrenceRules = db.all('SELECT * FROM recurrence_rules WHERE workspace_id = ? ORDER BY created_at DESC', workspaceId);
  const media = db.all(
    `SELECT id, filename_orig, mime_type, kind, size_bytes, sha256, width, height, alt_text, tags_json, created_at
     FROM media_assets WHERE workspace_id = ? ORDER BY created_at DESC`,
    workspaceId
  );
  const analytics = db.all(
    `SELECT platform, remote_post_id, metric_date, published_at_utc, impressions, reach, likes, comments, shares, saves, clicks, views, followers
     FROM analytics_snapshots WHERE workspace_id = ? ORDER BY metric_date DESC`,
    workspaceId
  );

  return {
    exportVersion: 1,
    exportedAt: new Date().toISOString(),
    note: 'OAuth tokens and secrets are intentionally excluded from JSON exports for security. Use encrypted SQLite backups + .env stored separately for full disaster recovery.',
    workspace,
    accounts,
    posts,
    postTargets: targets,
    templates,
    recurrenceRules,
    mediaManifest: media,
    analytics,
  };
}

export function exportPostsCsv(db: Db, workspaceId: string): string {
  const rows = db.all<Record<string, unknown>>(
    `SELECT p.id, p.title, p.base_content, p.base_link, p.status AS post_status,
            p.scheduled_local_iso, p.scheduled_timezone, p.scheduled_at_utc,
            t.platform, t.account_type, t.status AS target_status, t.remote_post_url,
            t.published_at_utc, t.last_error_code, t.last_error_message
     FROM posts p
     LEFT JOIN post_targets t ON t.post_id = p.id
     WHERE p.workspace_id = ?
     ORDER BY COALESCE(p.scheduled_at_utc, p.created_at) DESC`,
    workspaceId
  );

  const headers = [
    'post_id',
    'title',
    'content',
    'link',
    'post_status',
    'scheduled_local',
    'timezone',
    'scheduled_utc',
    'platform',
    'account_type',
    'target_status',
    'remote_url',
    'published_utc',
    'error_code',
    'error_message',
  ];

  const lines = [headers.join(',')];
  for (const r of rows) {
    lines.push(
      [
        r.id,
        r.title,
        r.base_content,
        r.base_link,
        r.post_status,
        r.scheduled_local_iso,
        r.scheduled_timezone,
        r.scheduled_at_utc,
        r.platform,
        r.account_type,
        r.target_status,
        r.remote_post_url,
        r.published_at_utc,
        r.last_error_code,
        r.last_error_message,
      ]
        .map(csvEscape)
        .join(',')
    );
  }
  return lines.join('\r\n');
}

export function exportAnalyticsCsv(db: Db, workspaceId: string): string {
  const rows = db.all<Record<string, unknown>>(
    `SELECT metric_date, platform, remote_post_id, published_at_utc, impressions, reach,
            views, likes, comments, shares, saves, clicks, followers
     FROM analytics_snapshots
     WHERE workspace_id = ?
     ORDER BY metric_date DESC, platform ASC`,
    workspaceId
  );
  const headers = [
    'metric_date',
    'platform',
    'remote_post_id',
    'published_at_utc',
    'impressions',
    'reach',
    'views',
    'likes',
    'comments',
    'shares',
    'saves',
    'clicks',
    'followers',
  ];
  const lines = [headers.join(',')];
  for (const r of rows) {
    lines.push(headers.map((h) => csvEscape(r[h])).join(','));
  }
  return lines.join('\r\n');
}

export function createDatabaseSnapshot(db: Db, config: AppConfig): { filename: string; filePath: string; sizeBytes: number } {
  fs.mkdirSync(config.backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `meridian-snapshot-${stamp}.sqlite`;
  const filePath = safeResolveInside(config.backupDir, filename);
  db.snapshotTo(filePath);
  const stat = fs.statSync(filePath);
  return { filename, filePath, sizeBytes: stat.size };
}

export function listBackupSnapshots(config: AppConfig): Array<{ filename: string; sizeBytes: number; createdAt: string }> {
  if (!fs.existsSync(config.backupDir)) return [];
  return fs
    .readdirSync(config.backupDir)
    .filter((f) => f.endsWith('.sqlite') || f.endsWith('.sqlite.gz') || f.endsWith('.tar.gz'))
    .map((filename) => {
      const full = path.join(config.backupDir, filename);
      const stat = fs.statSync(full);
      return { filename, sizeBytes: stat.size, createdAt: stat.mtime.toISOString() };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
