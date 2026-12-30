import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

export type Row = Record<string, unknown>;

/**
 * Normalizes node:sqlite null-prototype row objects into plain JS objects.
 */
function normalizeRow<T = Row>(row: unknown): T | undefined {
  if (row === undefined || row === null) return undefined;
  return Object.assign({}, row) as T;
}

export class Db {
  readonly raw: DatabaseSync;
  readonly dbPath: string;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.raw = new DatabaseSync(dbPath);
    this.configurePragmas();
    this.migrate();
  }

  private configurePragmas(): void {
    this.raw.exec('PRAGMA busy_timeout = 5000;');
    this.raw.exec('PRAGMA foreign_keys = ON;');
    if (this.dbPath !== ':memory:') {
      this.raw.exec('PRAGMA journal_mode = WAL;');
      // FULL durability guarantees committed scheduled posts survive sudden power loss.
      this.raw.exec('PRAGMA synchronous = FULL;');
    }
  }

  get<T = Row>(sql: string, ...params: SQLInputValue[]): T | undefined {
    const stmt = this.raw.prepare(sql);
    return normalizeRow<T>(stmt.get(...params));
  }

  all<T = Row>(sql: string, ...params: SQLInputValue[]): T[] {
    const stmt = this.raw.prepare(sql);
    return stmt.all(...params).map((r) => Object.assign({}, r) as T);
  }

  run(sql: string, ...params: SQLInputValue[]): { changes: number | bigint; lastInsertRowid: number | bigint } {
    const stmt = this.raw.prepare(sql);
    return stmt.run(...params);
  }

  exec(sql: string): void {
    this.raw.exec(sql);
  }

  transaction<T>(fn: () => T): T {
    this.raw.exec('BEGIN IMMEDIATE;');
    try {
      const result = fn();
      this.raw.exec('COMMIT;');
      return result;
    } catch (err) {
      try {
        this.raw.exec('ROLLBACK;');
      } catch {
        // ignore rollback error if transaction already aborted
      }
      throw err;
    }
  }

  /**
   * Creates an atomic, consistent hot backup snapshot without stopping the scheduler.
   */
  snapshotTo(destPath: string): void {
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    if (fs.existsSync(destPath)) {
      fs.unlinkSync(destPath);
    }
    const escaped = destPath.replace(/'/g, "''");
    this.raw.exec(`VACUUM INTO '${escaped}';`);
  }

  close(): void {
    this.raw.close();
  }

  private migrate(): void {
    this.raw.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        applied_at TEXT NOT NULL
      );
    `);

    const applied = new Set(
      this.all<{ version: number }>('SELECT version FROM schema_migrations').map((r) => r.version)
    );

    const migrations: Array<{ version: number; sql: string }> = [
      {
        version: 1,
        sql: `
          CREATE TABLE users (
            id TEXT PRIMARY KEY,
            email TEXT NOT NULL UNIQUE COLLATE NOCASE,
            display_name TEXT NOT NULL,
            password_hash TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'admin',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            last_login_at TEXT
          );

          CREATE TABLE sessions (
            id TEXT PRIMARY KEY,
            token_hash TEXT NOT NULL UNIQUE,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            expires_at TEXT NOT NULL,
            ip TEXT,
            user_agent TEXT,
            created_at TEXT NOT NULL
          );
          CREATE INDEX idx_sessions_user ON sessions(user_id);
          CREATE INDEX idx_sessions_expires ON sessions(expires_at);

          CREATE TABLE workspaces (
            id TEXT PRIMARY KEY,
            slug TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            accent_color TEXT NOT NULL DEFAULT '#2334D0',
            timezone TEXT NOT NULL DEFAULT 'America/New_York',
            x_monthly_budget_cents INTEGER NOT NULL DEFAULT 0,
            x_spent_month_key TEXT NOT NULL DEFAULT '',
            x_spent_millicents INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );

          CREATE TABLE oauth_states (
            state_hash TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            platform TEXT NOT NULL,
            account_type TEXT NOT NULL DEFAULT 'default',
            code_verifier_enc TEXT,
            redirect_uri TEXT NOT NULL,
            extra_json TEXT NOT NULL DEFAULT '{}',
            expires_at TEXT NOT NULL,
            created_at TEXT NOT NULL
          );

          CREATE TABLE social_accounts (
            id TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            platform TEXT NOT NULL,
            account_type TEXT NOT NULL DEFAULT 'default',
            external_id TEXT NOT NULL,
            handle TEXT NOT NULL DEFAULT '',
            display_name TEXT NOT NULL,
            avatar_url TEXT,
            access_token_enc TEXT,
            refresh_token_enc TEXT,
            token_expires_at TEXT,
            token_last_refreshed_at TEXT,
            scopes TEXT NOT NULL DEFAULT '',
            metadata_json TEXT NOT NULL DEFAULT '{}',
            status TEXT NOT NULL DEFAULT 'connected',
            last_error TEXT,
            last_synced_at TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            UNIQUE(workspace_id, platform, account_type, external_id)
          );
          CREATE INDEX idx_accounts_workspace ON social_accounts(workspace_id);
          CREATE INDEX idx_accounts_status ON social_accounts(status);

          CREATE TABLE media_assets (
            id TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            filename_orig TEXT NOT NULL,
            storage_key TEXT NOT NULL UNIQUE,
            mime_type TEXT NOT NULL,
            kind TEXT NOT NULL,
            size_bytes INTEGER NOT NULL,
            sha256 TEXT NOT NULL,
            width INTEGER,
            height INTEGER,
            duration_sec REAL,
            alt_text TEXT NOT NULL DEFAULT '',
            tags_json TEXT NOT NULL DEFAULT '[]',
            created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
            created_at TEXT NOT NULL,
            UNIQUE(workspace_id, sha256)
          );
          CREATE INDEX idx_media_workspace ON media_assets(workspace_id, created_at DESC);

          CREATE TABLE post_templates (
            id TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            name TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            base_title TEXT NOT NULL DEFAULT '',
            base_content TEXT NOT NULL DEFAULT '',
            base_link TEXT NOT NULL DEFAULT '',
            hashtags_json TEXT NOT NULL DEFAULT '[]',
            media_ids_json TEXT NOT NULL DEFAULT '[]',
            platform_overrides_json TEXT NOT NULL DEFAULT '{}',
            target_platforms_json TEXT NOT NULL DEFAULT '[]',
            created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          CREATE INDEX idx_templates_workspace ON post_templates(workspace_id);

          CREATE TABLE recurrence_rules (
            id TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            name TEXT NOT NULL,
            frequency TEXT NOT NULL,
            interval_val INTEGER NOT NULL DEFAULT 1,
            weekdays_json TEXT NOT NULL DEFAULT '[]',
            day_of_month INTEGER,
            time_of_day TEXT NOT NULL,
            timezone TEXT NOT NULL,
            starts_on TEXT NOT NULL,
            ends_on TEXT,
            max_occurrences INTEGER,
            generated_count INTEGER NOT NULL DEFAULT 0,
            active INTEGER NOT NULL DEFAULT 1,
            last_generated_for TEXT,
            template_payload_json TEXT NOT NULL DEFAULT '{}',
            created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          CREATE INDEX idx_recurrence_active ON recurrence_rules(active, workspace_id);

          CREATE TABLE posts (
            id TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            title TEXT NOT NULL DEFAULT '',
            base_content TEXT NOT NULL DEFAULT '',
            base_link TEXT NOT NULL DEFAULT '',
            hashtags_json TEXT NOT NULL DEFAULT '[]',
            media_ids_json TEXT NOT NULL DEFAULT '[]',
            status TEXT NOT NULL DEFAULT 'draft',
            scheduled_at_utc TEXT,
            scheduled_timezone TEXT NOT NULL DEFAULT 'America/New_York',
            scheduled_local_iso TEXT,
            recurrence_rule_id TEXT REFERENCES recurrence_rules(id) ON DELETE SET NULL,
            recurrence_occurrence_key TEXT,
            template_id TEXT REFERENCES post_templates(id) ON DELETE SET NULL,
            created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            UNIQUE(recurrence_rule_id, recurrence_occurrence_key)
          );
          CREATE INDEX idx_posts_workspace_sched ON posts(workspace_id, scheduled_at_utc);
          CREATE INDEX idx_posts_status ON posts(status);

          CREATE TABLE post_targets (
            id TEXT PRIMARY KEY,
            post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            account_id TEXT REFERENCES social_accounts(id) ON DELETE SET NULL,
            platform TEXT NOT NULL,
            account_type TEXT NOT NULL DEFAULT 'default',
            caption_override TEXT,
            title_override TEXT,
            hashtags_override_json TEXT,
            link_override TEXT,
            media_ids_override_json TEXT,
            platform_options_json TEXT NOT NULL DEFAULT '{}',
            idempotency_key TEXT NOT NULL UNIQUE,
            status TEXT NOT NULL DEFAULT 'draft',
            scheduled_at_utc TEXT,
            attempts INTEGER NOT NULL DEFAULT 0,
            max_attempts INTEGER NOT NULL DEFAULT 5,
            next_retry_at_utc TEXT,
            lease_owner TEXT,
            lease_expires_at_utc TEXT,
            remote_publish_started_at TEXT,
            remote_post_id TEXT,
            remote_post_url TEXT,
            estimated_cost_millicents INTEGER NOT NULL DEFAULT 0,
            last_error_code TEXT,
            last_error_message TEXT,
            last_error_action TEXT,
            published_at_utc TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          CREATE INDEX idx_targets_due ON post_targets(status, scheduled_at_utc, next_retry_at_utc);
          CREATE INDEX idx_targets_post ON post_targets(post_id);
          CREATE INDEX idx_targets_workspace ON post_targets(workspace_id, status);

          CREATE TABLE publish_attempts (
            id TEXT PRIMARY KEY,
            post_target_id TEXT NOT NULL REFERENCES post_targets(id) ON DELETE CASCADE,
            attempt_number INTEGER NOT NULL,
            started_at_utc TEXT NOT NULL,
            finished_at_utc TEXT NOT NULL,
            outcome TEXT NOT NULL,
            http_status INTEGER,
            error_code TEXT,
            error_message TEXT,
            actionable_hint TEXT,
            response_meta_json TEXT NOT NULL DEFAULT '{}'
          );
          CREATE INDEX idx_attempts_target ON publish_attempts(post_target_id, attempt_number DESC);

          CREATE TABLE analytics_snapshots (
            id TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            account_id TEXT NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
            platform TEXT NOT NULL,
            post_target_id TEXT REFERENCES post_targets(id) ON DELETE SET NULL,
            remote_post_id TEXT NOT NULL,
            metric_date TEXT NOT NULL,
            published_at_utc TEXT,
            impressions INTEGER NOT NULL DEFAULT 0,
            reach INTEGER NOT NULL DEFAULT 0,
            likes INTEGER NOT NULL DEFAULT 0,
            comments INTEGER NOT NULL DEFAULT 0,
            shares INTEGER NOT NULL DEFAULT 0,
            saves INTEGER NOT NULL DEFAULT 0,
            clicks INTEGER NOT NULL DEFAULT 0,
            views INTEGER NOT NULL DEFAULT 0,
            followers INTEGER,
            raw_json TEXT NOT NULL DEFAULT '{}',
            captured_at_utc TEXT NOT NULL,
            UNIQUE(account_id, remote_post_id, metric_date)
          );
          CREATE INDEX idx_analytics_workspace_date ON analytics_snapshots(workspace_id, metric_date);
          CREATE INDEX idx_analytics_published ON analytics_snapshots(workspace_id, published_at_utc);

          CREATE TABLE notifications (
            id TEXT PRIMARY KEY,
            workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
            severity TEXT NOT NULL,
            category TEXT NOT NULL,
            title TEXT NOT NULL,
            message TEXT NOT NULL,
            action_url TEXT,
            read_at TEXT,
            created_at TEXT NOT NULL
          );
          CREATE INDEX idx_notifications_unread ON notifications(read_at, created_at DESC);

          CREATE TABLE activity_logs (
            id TEXT PRIMARY KEY,
            workspace_id TEXT REFERENCES workspaces(id) ON DELETE SET NULL,
            user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
            action TEXT NOT NULL,
            entity_type TEXT NOT NULL,
            entity_id TEXT,
            summary TEXT NOT NULL,
            meta_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL
          );
          CREATE INDEX idx_activity_workspace_time ON activity_logs(workspace_id, created_at DESC);

          CREATE TABLE rate_limit_state (
            bucket_key TEXT PRIMARY KEY,
            remaining INTEGER,
            reset_at_utc TEXT,
            cooldown_until_utc TEXT,
            updated_at TEXT NOT NULL
          );

          CREATE TABLE cost_ledger (
            id TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
            post_target_id TEXT REFERENCES post_targets(id) ON DELETE SET NULL,
            platform TEXT NOT NULL,
            month_key TEXT NOT NULL,
            millicents INTEGER NOT NULL,
            reason TEXT NOT NULL,
            created_at TEXT NOT NULL
          );
          CREATE INDEX idx_cost_workspace_month ON cost_ledger(workspace_id, platform, month_key);

          CREATE TABLE scheduler_state (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
        `,
      },
    ];

    for (const m of migrations) {
      if (applied.has(m.version)) continue;
      this.transaction(() => {
        this.raw.exec(m.sql);
        this.run(
          'INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)',
          m.version,
          new Date().toISOString()
        );
      });
    }
  }
}

export function seedDefaultWorkspaces(db: Db, timezone = 'America/New_York'): void {
  const existing = db.get<{ c: number }>('SELECT COUNT(*) as c FROM workspaces');
  if (existing && existing.c > 0) return;
  const now = new Date().toISOString();
  db.run(
    `INSERT INTO workspaces (id, slug, name, description, accent_color, timezone, x_monthly_budget_cents, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    'ws_moral_coalition',
    'moral-coalition',
    'The Moral Coalition',
    'Primary organization workspace for campaigns, essays, shorts, and public updates.',
    '#2334D0',
    timezone,
    now,
    now
  );
  db.run(
    `INSERT INTO workspaces (id, slug, name, description, accent_color, timezone, x_monthly_budget_cents, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    'ws_personal',
    'personal',
    'Personal',
    'Personal brand and individual creator accounts.',
    '#0F766E',
    timezone,
    now,
    now
  );
}
