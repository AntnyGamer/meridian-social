import http from 'node:http';
import type { AppConfig } from './config.js';
import type { Db } from './db.js';
import { seedDefaultWorkspaces } from './db.js';
import { generateId, hashPassword, randomToken, sha256Hex, verifyPassword } from './crypto.js';
import { getClientIp } from './security.js';

export const SESSION_COOKIE_NAME = 'meridian_session';
const SESSION_TTL_MS = 14 * 24 * 3600_000; // 14 days

export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
  role: 'admin' | 'editor';
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const pair of cookieHeader.split(';')) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

export function buildSessionCookie(token: string, config: AppConfig, maxAgeSec: number): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSec}`,
  ];
  if (config.cookieSecure) parts.push('Secure');
  return parts.join('; ');
}

export function clearSessionCookie(config: AppConfig): string {
  return buildSessionCookie('', config, 0);
}

export function hasAnyUser(db: Db): boolean {
  const row = db.get<{ c: number }>('SELECT COUNT(*) as c FROM users');
  return Boolean(row && row.c > 0);
}

/**
 * Ensures a single local owner account and The Moral Coalition workspace exist when
 * running in loopback-only desktop mode (DISABLE_AUTH=true).
 */
export function ensureLocalOwnerUser(db: Db, timezone = 'America/New_York'): AuthUser {
  seedDefaultWorkspaces(db, timezone);
  const existing = db.get<{
    id: string;
    email: string;
    display_name: string;
    role: 'admin' | 'editor';
  }>('SELECT id, email, display_name, role FROM users ORDER BY created_at ASC LIMIT 1');
  if (existing) {
    return {
      id: existing.id,
      email: existing.email,
      displayName: existing.display_name,
      role: existing.role,
    };
  }
  const now = new Date().toISOString();
  const id = 'usr_local_owner';
  const email = 'local@themoralcoalition.org';
  const displayName = 'The Moral Coalition';
  const unusablePassword = randomToken(48);
  db.run(
    `INSERT INTO users (id, email, display_name, password_hash, role, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'admin', ?, ?)`,
    id,
    email,
    displayName,
    hashPassword(unusablePassword),
    now,
    now
  );
  return { id, email, displayName, role: 'admin' };
}

export function createUser(
  db: Db,
  email: string,
  displayName: string,
  password: string,
  role: 'admin' | 'editor' = 'admin'
): AuthUser {
  const normEmail = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normEmail)) {
    throw new Error('Please enter a valid email address.');
  }
  if (password.length < 10) {
    throw new Error('Password must be at least 10 characters long.');
  }
  const now = new Date().toISOString();
  const id = generateId('usr');
  const passwordHash = hashPassword(password);
  db.run(
    `INSERT INTO users (id, email, display_name, password_hash, role, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    id,
    normEmail,
    displayName.trim() || normEmail.split('@')[0],
    passwordHash,
    role,
    now,
    now
  );
  return { id, email: normEmail, displayName: displayName.trim() || normEmail.split('@')[0], role };
}

export function authenticateUser(db: Db, email: string, password: string): AuthUser | null {
  const normEmail = email.trim().toLowerCase();
  const row = db.get<{
    id: string;
    email: string;
    display_name: string;
    password_hash: string;
    role: 'admin' | 'editor';
  }>('SELECT id, email, display_name, password_hash, role FROM users WHERE email = ?', normEmail);
  if (!row) {
    // Burn a consistent scrypt check to reduce timing oracle on user enumeration
    verifyPassword(password, 'scrypt:16384:8:1:AAAAAAAAAAAAAAAAAAAAAA:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
    return null;
  }
  if (!verifyPassword(password, row.password_hash)) return null;
  db.run('UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?', new Date().toISOString(), new Date().toISOString(), row.id);
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
  };
}

export function createSession(db: Db, userId: string, req: http.IncomingMessage): { token: string; expiresAt: string } {
  const token = randomToken(32);
  const tokenHash = sha256Hex(token);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS).toISOString();
  const ua = typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'].slice(0, 240) : null;
  db.run(
    `INSERT INTO sessions (id, token_hash, user_id, expires_at, ip, user_agent, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    generateId('ses'),
    tokenHash,
    userId,
    expiresAt,
    getClientIp(req),
    ua,
    now.toISOString()
  );
  // Prune expired sessions lazily
  db.run('DELETE FROM sessions WHERE expires_at <= ?', now.toISOString());
  return { token, expiresAt };
}

export function getSessionUser(db: Db, req: http.IncomingMessage): AuthUser | null {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[SESSION_COOKIE_NAME];
  if (!token || token.length < 16) return null;
  const tokenHash = sha256Hex(token);
  const now = new Date().toISOString();
  const row = db.get<{
    id: string;
    email: string;
    display_name: string;
    role: 'admin' | 'editor';
    expires_at: string;
  }>(
    `SELECT u.id, u.email, u.display_name, u.role, s.expires_at
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ?`,
    tokenHash,
    now
  );
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
  };
}

export function revokeSession(db: Db, req: http.IncomingMessage): void {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[SESSION_COOKIE_NAME];
  if (!token) return;
  db.run('DELETE FROM sessions WHERE token_hash = ?', sha256Hex(token));
}

export function changeUserPassword(db: Db, userId: string, currentPassword: string, newPassword: string): void {
  const row = db.get<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = ?', userId);
  if (!row || !verifyPassword(currentPassword, row.password_hash)) {
    throw new Error('Current password is incorrect.');
  }
  if (newPassword.length < 10) {
    throw new Error('New password must be at least 10 characters long.');
  }
  const now = new Date().toISOString();
  db.run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', hashPassword(newPassword), now, userId);
  // Invalidate all other sessions so stolen cookies stop working immediately.
  db.run('DELETE FROM sessions WHERE user_id = ?', userId);
}
