import http from 'node:http';
import fs from 'node:fs';
import type { AppConfig } from './config.js';
import type { Db } from './db.js';
import type { AuthUser } from './auth.js';
import type { Scheduler } from './scheduler.js';
import { redactSecrets } from './security.js';

export interface RouteContext {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  url: URL;
  pathname: string;
  method: string;
  db: Db;
  config: AppConfig;
  scheduler: Scheduler;
  user: AuthUser | null;
}

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function sendJson(res: http.ServerResponse, status: number, data: unknown, extraHeaders?: Record<string, string | string[]>): void {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

export function sendError(res: http.ServerResponse, status: number, message: string): void {
  sendJson(res, status, { error: redactSecrets(message) });
}

export function sendText(res: http.ServerResponse, status: number, body: string, contentType: string, filename?: string): void {
  const headers: Record<string, string> = {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
  };
  if (filename) {
    const safe = filename.replace(/[^A-Za-z0-9._-]/g, '_');
    headers['Content-Disposition'] = `attachment; filename="${safe}"`;
  }
  res.writeHead(status, headers);
  res.end(body);
}

export function redirect(res: http.ServerResponse, location: string): void {
  res.writeHead(302, { Location: location, 'Cache-Control': 'no-store' });
  res.end();
}

export async function readJsonBody<T = Record<string, unknown>>(
  req: http.IncomingMessage,
  maxBytes = 2 * 1024 * 1024
): Promise<T> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new HttpError(413, 'Request body is too large.');
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {} as T;
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new HttpError(400, 'Invalid JSON body.');
  }
}

export function requireAuth(ctx: RouteContext): AuthUser {
  if (!ctx.user) throw new HttpError(401, 'Authentication required.');
  return ctx.user;
}

export function requireWorkspace(db: Db, workspaceId: string | null | undefined): {
  id: string;
  slug: string;
  name: string;
  timezone: string;
  x_monthly_budget_cents: number;
  x_spent_month_key: string;
  x_spent_millicents: number;
} {
  if (!workspaceId) throw new HttpError(400, 'workspaceId is required.');
  const ws = db.get<{
    id: string;
    slug: string;
    name: string;
    timezone: string;
    x_monthly_budget_cents: number;
    x_spent_month_key: string;
    x_spent_millicents: number;
  }>(
    'SELECT id, slug, name, timezone, x_monthly_budget_cents, x_spent_month_key, x_spent_millicents FROM workspaces WHERE id = ?',
    workspaceId
  );
  if (!ws) throw new HttpError(404, 'Workspace not found.');
  return ws;
}

export function streamFile(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  filePath: string,
  mimeType: string,
  downloadFilename?: string
): void {
  if (!fs.existsSync(filePath)) {
    sendError(res, 404, 'File not found.');
    return;
  }
  const stat = fs.statSync(filePath);
  const headers: Record<string, string | number> = {
    'Content-Type': mimeType,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=300',
  };
  if (downloadFilename) {
    const safe = downloadFilename.replace(/[^A-Za-z0-9._-]/g, '_');
    headers['Content-Disposition'] = `attachment; filename="${safe}"`;
  }

  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (m) {
      const start = m[1] ? Number.parseInt(m[1], 10) : 0;
      const end = m[2] ? Math.min(stat.size - 1, Number.parseInt(m[2], 10)) : stat.size - 1;
      if (start <= end && start < stat.size) {
        res.writeHead(206, {
          ...headers,
          'Content-Range': `bytes ${start}-${end}/${stat.size}`,
          'Content-Length': end - start + 1,
        });
        fs.createReadStream(filePath, { start, end }).pipe(res);
        return;
      }
    }
  }

  res.writeHead(200, { ...headers, 'Content-Length': stat.size });
  fs.createReadStream(filePath).pipe(res);
}
