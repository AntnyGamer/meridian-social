import type { AppConfig } from './config.js';
import type { Db } from './db.js';
import { generateId } from './crypto.js';
import { redactSecrets, validateExternalHttpsUrl } from './security.js';

export type NotificationSeverity = 'info' | 'warning' | 'error';
export type NotificationCategory =
  | 'publish_failed'
  | 'token_expiring'
  | 'token_expired'
  | 'budget_cap'
  | 'system';

export function logActivity(
  db: Db,
  params: {
    workspaceId?: string | null;
    userId?: string | null;
    action: string;
    entityType: string;
    entityId?: string | null;
    summary: string;
    meta?: Record<string, unknown>;
  }
): void {
  const safeMeta = redactSecrets(JSON.stringify(params.meta ?? {}));
  db.run(
    `INSERT INTO activity_logs (id, workspace_id, user_id, action, entity_type, entity_id, summary, meta_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    generateId('act'),
    params.workspaceId ?? null,
    params.userId ?? null,
    params.action,
    params.entityType,
    params.entityId ?? null,
    redactSecrets(params.summary).slice(0, 500),
    safeMeta,
    new Date().toISOString()
  );
}

export async function emitNotification(
  db: Db,
  config: AppConfig,
  params: {
    workspaceId?: string | null;
    severity: NotificationSeverity;
    category: NotificationCategory;
    title: string;
    message: string;
    actionUrl?: string;
    dedupeWindowMinutes?: number;
  }
): Promise<string | null> {
  const safeTitle = redactSecrets(params.title).slice(0, 200);
  const safeMsg = redactSecrets(params.message).slice(0, 1200);

  if (params.dedupeWindowMinutes && params.dedupeWindowMinutes > 0) {
    const cutoff = new Date(Date.now() - params.dedupeWindowMinutes * 60_000).toISOString();
    const existing = db.get<{ id: string }>(
      `SELECT id FROM notifications
       WHERE category = ? AND title = ? AND COALESCE(workspace_id, '') = ? AND created_at >= ?
       LIMIT 1`,
      params.category,
      safeTitle,
      params.workspaceId ?? '',
      cutoff
    );
    if (existing) return null;
  }

  const id = generateId('ntf');
  db.run(
    `INSERT INTO notifications (id, workspace_id, severity, category, title, message, action_url, read_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
    id,
    params.workspaceId ?? null,
    params.severity,
    params.category,
    safeTitle,
    safeMsg,
    params.actionUrl ?? null,
    new Date().toISOString()
  );

  // Optional zero-cost external webhook (Discord / Slack / ntfy / custom HTTPS endpoint)
  if (config.notificationWebhookUrl && params.severity !== 'info') {
    try {
      const targetUrl = validateExternalHttpsUrl(config.notificationWebhookUrl);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      try {
        await fetch(targetUrl.toString(), {
          method: 'POST',
          redirect: 'manual',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            app: config.appName,
            severity: params.severity,
            category: params.category,
            title: safeTitle,
            message: safeMsg,
            // Discord/Slack convenience fields
            content: `[${config.appName}] ${params.severity.toUpperCase()}: ${safeTitle}\n${safeMsg}`,
            text: `[${config.appName}] ${params.severity.toUpperCase()}: ${safeTitle}\n${safeMsg}`,
            timestamp: new Date().toISOString(),
          }),
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }
    } catch {
      // Never break publishing flow due to webhook delivery failure.
    }
  }

  return id;
}
