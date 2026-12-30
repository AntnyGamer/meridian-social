import { useState, type FormEvent } from 'react';
import { RefreshCw, Unlink, Link2 } from 'lucide-react';
import { api } from '../api';
import type { PlatformId, PlatformInfo, SocialAccount, Workspace } from '../types';
import { PlatformBadge, StatusPill, TierPill } from '../components/PlatformBadge';

const TMC_HANDLE_HINTS: Partial<Record<PlatformId, string>> = {
  youtube: '@TheMoralCoalition',
  instagram: '@the.moral.coalition',
  tiktok: '@the.moral.coalition',
  x: '@MoralCoalition',
  facebook: 'Facebook Page (Groups API deprecated by Meta)',
};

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
      onToast(`Connected @${res.account.handle}.`, 'success');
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
      onToast(err instanceof Error ? err.message : 'Could not start connection.', 'error');
      setBusy(null);
    }
  };

  const refreshAccount = async (id: string) => {
    setBusy(id);
    try {
      await api.post(`/api/accounts/${id}/refresh`);
      onToast('Token refreshed.', 'success');
      onChanged();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Refresh failed.', 'error');
    } finally {
      setBusy(null);
    }
  };

  const disconnect = async (acc: SocialAccount) => {
    if (!window.confirm(`Disconnect ${acc.displayName}?`)) return;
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
      {accounts.length > 0 && (
        <div className="card mb-3">
          <div className="card-header">
            <h3 className="card-title">Connected Channels</h3>
            <span className="faint">{accounts.length} active</span>
          </div>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Channel</th>
                  <th>Account</th>
                  <th>Token</th>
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
                        <div className="faint" style={{ fontSize: 12 }}>{acc.handle}</div>
                        {acc.lastError && (
                          <div style={{ color: 'var(--red)', fontSize: 11.5, marginTop: 2 }}>{acc.lastError}</div>
                        )}
                      </td>
                      <td className="muted" style={{ fontSize: 12 }}>
                        {acc.tokenExpiresAt === null
                          ? 'Non-expiring'
                          : acc.tokenDaysLeft !== null && acc.tokenDaysLeft >= 0
                            ? `${acc.tokenDaysLeft}d left${acc.hasRefreshToken ? ' · auto' : ''}`
                            : 'Expired'}
                      </td>
                      <td><StatusPill status={acc.status} /></td>
                      <td style={{ textAlign: 'right' }}>
                        <div className="row" style={{ justifyContent: 'flex-end' }}>
                          {plat?.supportsTokenRefresh && (
                            <button className="btn btn-sm" disabled={busy === acc.id} onClick={() => void refreshAccount(acc.id)}>
                              <RefreshCw size={12} /> Refresh
                            </button>
                          )}
                          <button className="btn btn-sm btn-danger" onClick={() => void disconnect(acc)}>
                            <Unlink size={12} /> Remove
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="row-between mb-3">
        <div>
          <h3 className="card-title">Automated Publishing Channels</h3>
          <p className="card-sub">
            Only platforms with official automated publishing APIs are shown. All tokens are AES-256-GCM encrypted.
          </p>
        </div>
      </div>

      <div className="grid-auto">
        {platforms.map((p) => {
          const hint = TMC_HANDLE_HINTS[p.id];
          return (
            <div key={p.id} className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="row-between">
                <PlatformBadge platform={p.id} size="md" showName />
                <TierPill tier={p.supportTier} label={p.tierLabel.split(' · ')[0]} />
              </div>

              {hint && <div className="muted" style={{ fontSize: 12.5 }}>{hint}</div>}

              <div className="row">
                {p.id === 'bluesky' ? (
                  <button className="btn btn-primary btn-sm" onClick={() => setShowBskyForm(true)}>
                    <Link2 size={13} /> Connect
                  </button>
                ) : p.id === 'linkedin' ? (
                  <>
                    <button
                      className="btn btn-primary btn-sm"
                      disabled={!p.configured || busy !== null}
                      onClick={() => void startOAuth('linkedin', 'personal')}
                    >
                      <Link2 size={13} /> Personal
                    </button>
                    <button
                      className="btn btn-sm"
                      disabled={!p.configured || !p.linkedinOrgEnabled || busy !== null}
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
                    <Link2 size={13} /> Connect
                  </button>
                )}
                {!p.configured && (
                  <span className="faint" style={{ fontSize: 11.5 }}>Needs API keys</span>
                )}
              </div>

              <details className="details-clean">
                <summary>Setup details</summary>
                <div className="muted" style={{ fontSize: 12, marginTop: 8, display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <div><strong>Cost:</strong> {p.apiCostNote}</div>
                  <div><strong>Access:</strong> {p.approvalNote}</div>
                  <div><strong>Tokens:</strong> {p.tokenLifespanNote}</div>
                  {!p.configured && p.missingConfigKeys.length > 0 && (
                    <div><strong>Env keys:</strong> <code className="mono">{p.missingConfigKeys.join(', ')}</code></div>
                  )}
                </div>
              </details>
            </div>
          );
        })}
      </div>

      {showBskyForm && (
        <div className="modal-backdrop" onClick={() => setShowBskyForm(false)}>
          <form className="modal modal-sm" onClick={(e) => e.stopPropagation()} onSubmit={(e) => void connectBluesky(e)}>
            <div className="modal-head">
              <h3 className="card-title">Connect Bluesky</h3>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setShowBskyForm(false)}>Close</button>
            </div>
            <div className="modal-body">
              <p className="muted" style={{ fontSize: 12.5, marginTop: 0 }}>
                Create an App Password in Bluesky (<strong>Settings &rarr; Privacy and Security &rarr; App Passwords</strong>).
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
                <label>PDS Server</label>
                <input className="input" value={bskyPds} onChange={(e) => setBskyPds(e.target.value)} />
              </div>
            </div>
            <div className="modal-foot">
              <button type="button" className="btn" onClick={() => setShowBskyForm(false)}>Cancel</button>
              <button type="submit" className="btn btn-primary" disabled={busy === 'bluesky'}>
                {busy === 'bluesky' ? 'Connecting…' : 'Connect'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
