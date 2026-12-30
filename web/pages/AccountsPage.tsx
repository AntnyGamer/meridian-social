import { useState, type FormEvent } from 'react';
import { RefreshCw, Unlink, Link2, Lock, AlertTriangle } from 'lucide-react';
import { api } from '../api';
import type { PlatformId, PlatformInfo, SocialAccount, Workspace } from '../types';
import { PlatformBadge, StatusPill, TierPill } from '../components/PlatformBadge';

export function AccountsPage({
  workspace,
  platforms,
  accounts,
  onChanged,
  onToast,
}: {
  workspace: Workspace;
  platforms: PlatformInfo[];
  accounts: SocialAccount[];
  onChanged: () => void;
  onToast: (msg: string, kind?: 'success' | 'error' | 'info') => void;
}) {
  const [showBskyForm, setShowBskyForm] = useState(false);
  const [bskyHandle, setBskyHandle] = useState('');
  const [bskyPassword, setBskyPassword] = useState('');
  const [bskyPds, setBskyPds] = useState('https://bsky.social');
  const [busy, setBusy] = useState<string | null>(null);

  const connectBluesky = async (e: FormEvent) => {
    e.preventDefault();
    setBusy('bluesky');
    try {
      const res = await api.post<{ account: SocialAccount }>('/api/accounts/bluesky/connect', {
        workspaceId: workspace.id,
        identifier: bskyHandle,
        appPassword: bskyPassword,
        pdsUrl: bskyPds,
      });
      onToast(`Connected Bluesky account @${res.account.handle}.`, 'success');
      setShowBskyForm(false);
      setBskyHandle('');
      setBskyPassword('');
      onChanged();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Bluesky connection failed.', 'error');
    } finally {
      setBusy(null);
    }
  };

  const startOAuth = async (platform: PlatformId, accountType = 'default') => {
    setBusy(`${platform}:${accountType}`);
    try {
      const res = await api.post<{ authorizationUrl: string }>('/api/accounts/oauth/start', {
        workspaceId: workspace.id,
        platform,
        accountType,
      });
      window.location.href = res.authorizationUrl;
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not start OAuth flow.', 'error');
      setBusy(null);
    }
  };

  const refreshAccount = async (id: string) => {
    setBusy(id);
    try {
      await api.post(`/api/accounts/${id}/refresh`);
      onToast('Token refreshed and re-encrypted.', 'success');
      onChanged();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Refresh failed.', 'error');
    } finally {
      setBusy(null);
    }
  };

  const disconnect = async (acc: SocialAccount) => {
    if (!window.confirm(`Disconnect ${acc.displayName} from ${workspace.name}?`)) return;
    try {
      await api.del(`/api/accounts/${acc.id}`);
      onToast(`Disconnected ${acc.displayName}.`, 'success');
      onChanged();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Disconnect failed.', 'error');
    }
  };

  return (
    <div>
      <div className="alert alert-blue">
        <Lock size={15} style={{ flexShrink: 0, marginTop: 1 }} />
        <div>
          All OAuth tokens, refresh tokens, and Bluesky App Passwords are encrypted at rest with{' '}
          <strong>AES-256-GCM</strong> (AAD-bound to each account ID) and never exposed to the browser or logs.
        </div>
      </div>

      {/* Connected Accounts */}
      <div className="card mb-3">
        <div className="card-header">
          <div>
            <h3 className="card-title">Connected Accounts — {workspace.name}</h3>
            <p className="card-sub">No artificial limits on connected accounts.</p>
          </div>
        </div>
        {accounts.length === 0 ? (
          <div className="empty-state">No accounts connected in {workspace.name} yet. Connect one below.</div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Platform</th>
                  <th>Account</th>
                  <th>Type</th>
                  <th>Token Health</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {accounts.map((acc) => {
                  const plat = platforms.find((p) => p.id === acc.platform);
                  return (
                    <tr key={acc.id}>
                      <td><PlatformBadge platform={acc.platform} size="sm" showName /></td>
                      <td>
                        <div style={{ fontWeight: 600 }}>{acc.displayName}</div>
                        <div className="faint" style={{ fontSize: 11.5 }}>{acc.handle}</div>
                        {acc.lastError && (
                          <div style={{ color: 'var(--red)', fontSize: 11, marginTop: 2 }}>{acc.lastError}</div>
                        )}
                      </td>
                      <td style={{ textTransform: 'capitalize' }} className="muted">{acc.accountType}</td>
                      <td className="muted" style={{ fontSize: 12 }}>
                        {acc.tokenExpiresAt === null
                          ? 'Non-expiring token'
                          : acc.tokenDaysLeft !== null && acc.tokenDaysLeft >= 0
                            ? `${acc.tokenDaysLeft}d remaining${acc.hasRefreshToken ? ' (auto-refresh)' : ''}`
                            : 'Expired'}
                      </td>
                      <td><StatusPill status={acc.status} /></td>
                      <td style={{ textAlign: 'right' }}>
                        <div className="row" style={{ justifyContent: 'flex-end' }}>
                          {plat?.supportsTokenRefresh && (
                            <button
                              className="btn btn-sm"
                              disabled={busy === acc.id}
                              onClick={() => void refreshAccount(acc.id)}
                            >
                              <RefreshCw size={12} /> Refresh
                            </button>
                          )}
                          <button className="btn btn-sm btn-danger" onClick={() => void disconnect(acc)}>
                            <Unlink size={12} /> Disconnect
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Platform Directory */}
      <h3 className="card-title mb-3">Connect &amp; Platform Compatibility</h3>
      <div className="grid-auto">
        {platforms.map((p) => (
          <div key={p.id} className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="row-between">
              <PlatformBadge platform={p.id} size="md" showName />
              <TierPill tier={p.supportTier} label={p.tierLabel} />
            </div>

            <div className="muted" style={{ fontSize: 12 }}>
              <div><strong>Cost:</strong> {p.apiCostNote}</div>
              <div className="mt-2"><strong>Approval:</strong> {p.approvalNote}</div>
              <div className="mt-2"><strong>Tokens:</strong> {p.tokenLifespanNote}</div>
              <div className="mt-2"><strong>Rate limits:</strong> {p.rateLimitNote}</div>
            </div>

            {!p.configured && p.missingConfigKeys.length > 0 && (
              <div className="alert alert-amber" style={{ marginBottom: 0, padding: '8px 10px', fontSize: 11.5 }}>
                <AlertTriangle size={13} style={{ flexShrink: 0, marginTop: 1 }} />
                <span>Set env key(s): <code className="mono">{p.missingConfigKeys.join(', ')}</code></span>
              </div>
            )}

            <div className="row" style={{ marginTop: 'auto', paddingTop: 4 }}>
              <span className="pill pill-slate" style={{ fontSize: 10.5 }}>
                {p.verificationStatus === 'live_verified' ? 'Live Verified' : 'Mock Tested (needs live creds)'}
              </span>
            </div>

            <div className="row">
              {p.id === 'bluesky' ? (
                <button className="btn btn-primary btn-sm" onClick={() => setShowBskyForm(true)}>
                  <Link2 size={13} /> Connect w/ App Password
                </button>
              ) : p.id === 'linkedin' ? (
                <>
                  <button
                    className="btn btn-primary btn-sm"
                    disabled={!p.configured || busy !== null}
                    onClick={() => void startOAuth('linkedin', 'personal')}
                  >
                    <Link2 size={13} /> Personal Profile
                  </button>
                  <button
                    className="btn btn-sm"
                    disabled={!p.configured || !p.linkedinOrgEnabled || busy !== null}
                    title={p.linkedinOrgEnabled ? 'Connect LinkedIn Company Page' : 'Requires Community Management API approval (LINKEDIN_ORG_ENABLED=true)'}
                    onClick={() => void startOAuth('linkedin', 'organization')}
                  >
                    Org Page
                  </button>
                </>
              ) : (
                <button
                  className="btn btn-primary btn-sm"
                  disabled={!p.configured || busy !== null}
                  onClick={() => void startOAuth(p.id)}
                >
                  <Link2 size={13} /> {p.id === 'reddit' ? 'Connect (Legacy Key)' : 'Connect via OAuth'}
                </button>
              )}
            </div>
          </div>
        ))}
      </div>

      {/* Bluesky App Password Modal */}
      {showBskyForm && (
        <div className="modal-backdrop" onClick={() => setShowBskyForm(false)}>
          <form className="modal modal-sm" onClick={(e) => e.stopPropagation()} onSubmit={(e) => void connectBluesky(e)}>
            <div className="modal-head">
              <h3 className="card-title">Connect Bluesky Account</h3>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setShowBskyForm(false)}>Close</button>
            </div>
            <div className="modal-body">
              <p className="muted" style={{ fontSize: 12.5, marginTop: 0 }}>
                Generate a dedicated App Password in Bluesky (<strong>Settings &rarr; Privacy and Security &rarr; App Passwords</strong>).
                Never use your main login password.
              </p>
              <div className="field">
                <label>Handle or Email</label>
                <input
                  className="input"
                  required
                  placeholder="themoralcoalition.bsky.social"
                  value={bskyHandle}
                  onChange={(e) => setBskyHandle(e.target.value)}
                />
              </div>
              <div className="field">
                <label>App Password</label>
                <input
                  type="password"
                  className="input"
                  required
                  placeholder="xxxx-xxxx-xxxx-xxxx"
                  value={bskyPassword}
                  onChange={(e) => setBskyPassword(e.target.value)}
                />
              </div>
              <div className="field">
                <label>PDS Server URL</label>
                <input className="input" value={bskyPds} onChange={(e) => setBskyPds(e.target.value)} />
              </div>
            </div>
            <div className="modal-foot">
              <button type="button" className="btn" onClick={() => setShowBskyForm(false)}>Cancel</button>
              <button type="submit" className="btn btn-primary" disabled={busy === 'bluesky'}>
                {busy === 'bluesky' ? 'Verifying…' : 'Connect Account'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
