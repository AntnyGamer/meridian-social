import { useState, type FormEvent } from 'react';
import { api } from '../api';
import type { AuthUser } from '../types';
import { COMMON_TIMEZONES } from '../utils/time';

export function AuthPage({
  appName,
  initialized,
  onAuthenticated,
}: {
  appName: string;
  initialized: boolean;
  onAuthenticated: (user: AuthUser) => void;
}) {
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [timezone, setTimezone] = useState(() => {
    try {
      const guess = Intl.DateTimeFormat().resolvedOptions().timeZone;
      return COMMON_TIMEZONES.includes(guess) ? guess : 'America/New_York';
    } catch {
      return 'America/New_York';
    }
  });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      if (initialized) {
        const res = await api.post<{ user: AuthUser }>('/api/auth/login', { email, password });
        onAuthenticated(res.user);
      } else {
        const res = await api.post<{ user: AuthUser }>('/api/auth/setup', {
          email,
          displayName,
          password,
          timezone,
        });
        onAuthenticated(res.user);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-page">
      <form className="auth-card" onSubmit={(e) => void handleSubmit(e)}>
        <div className="row" style={{ marginBottom: 18 }}>
          <div className="brand-mark">M</div>
          <div>
            <div style={{ fontWeight: 800, fontSize: 18, letterSpacing: '-0.02em' }}>{appName}</div>
            <div className="faint" style={{ fontSize: 12 }}>
              Self-hosted social scheduling &amp; analytics
            </div>
          </div>
        </div>

        <h2 style={{ fontSize: 17, margin: '0 0 6px' }}>
          {initialized ? 'Sign in to your workspace' : 'Create administrator account'}
        </h2>
        <p className="muted" style={{ fontSize: 12.5, margin: '0 0 18px' }}>
          {initialized
            ? 'Enter your credentials to access The Moral Coalition and Personal workspaces.'
            : 'First-time setup creates your admin account plus default workspaces for The Moral Coalition and Personal.'}
        </p>

        {error && <div className="alert alert-red">{error}</div>}

        {!initialized && (
          <div className="field">
            <label htmlFor="auth-name">Display Name</label>
            <input
              id="auth-name"
              className="input"
              required
              placeholder="Your name"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
            />
          </div>
        )}

        <div className="field">
          <label htmlFor="auth-email">Email</label>
          <input
            id="auth-email"
            type="email"
            className="input"
            required
            autoComplete="email"
            placeholder="you@themoralcoalition.org"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>

        <div className="field">
          <label htmlFor="auth-password">Password</label>
          <input
            id="auth-password"
            type="password"
            className="input"
            required
            minLength={initialized ? 1 : 10}
            autoComplete={initialized ? 'current-password' : 'new-password'}
            placeholder={initialized ? '••••••••' : 'At least 10 characters'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>

        {!initialized && (
          <div className="field">
            <label htmlFor="auth-tz">Default Timezone</label>
            <select id="auth-tz" className="select" value={timezone} onChange={(e) => setTimezone(e.target.value)}>
              {COMMON_TIMEZONES.map((tz) => (
                <option key={tz} value={tz}>{tz}</option>
              ))}
            </select>
          </div>
        )}

        <button className="btn btn-primary" type="submit" disabled={busy} style={{ width: '100%', padding: '10px 14px', marginTop: 6 }}>
          {busy ? 'Please wait…' : initialized ? 'Sign In' : 'Complete Setup'}
        </button>

        <div className="faint mt-3" style={{ fontSize: 11.5, textAlign: 'center' }}>
          Zero subscriptions · Encrypted local tokens · SQLite WAL persistence
        </div>
      </form>
    </div>
  );
}
