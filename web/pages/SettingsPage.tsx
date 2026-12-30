import { useState, useEffect, type FormEvent } from 'react';
import { Download, HardDrive, Shield, Server, Activity } from 'lucide-react';
import { api } from '../api';
import type { Workspace } from '../types';
import { COMMON_TIMEZONES, formatBytes } from '../utils/time';
import { ActivityPage } from './ActivityPage';

interface HealthInfo {
  status: string;
  uptimeSec: number;
  memoryRssMb: number;
  heapUsedMb: number;
  schedulerEnabled: boolean;
  schedulerLastHeartbeat: string | null;
}

export function SettingsPage({
  activeWorkspace,
  onWorkspacesChanged,
  onToast,
}: {
  activeWorkspace: Workspace;
  onWorkspacesChanged: () => void;
  onToast: (msg: string, kind?: 'success' | 'error' | 'info') => void;
}) {
  const [tab, setTab] = useState<'general' | 'activity' | 'backups' | 'health'>('general');
  const [wsTz, setWsTz] = useState(activeWorkspace.timezone);
  const [wsXBudget, setWsXBudget] = useState((activeWorkspace.xMonthlyBudgetCents / 100).toFixed(2));
  const [snapshots, setSnapshots] = useState<Array<{ filename: string; sizeBytes: number; createdAt: string }>>([]);
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [curPw, setCurPw] = useState('');
  const [newPw, setNewPw] = useState('');

  useEffect(() => {
    setWsTz(activeWorkspace.timezone);
    setWsXBudget((activeWorkspace.xMonthlyBudgetCents / 100).toFixed(2));
  }, [activeWorkspace]);

  const loadAux = () => {
    api.get<{ snapshots: Array<{ filename: string; sizeBytes: number; createdAt: string }> }>('/api/backups').then((r) => setSnapshots(r.snapshots)).catch(() => {});
    api.get<HealthInfo>('/api/health').then(setHealth).catch(() => {});
  };

  useEffect(() => {
    loadAux();
  }, []);

  const saveGeneral = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const budgetCents = Math.max(0, Math.round(Number.parseFloat(wsXBudget || '0') * 100));
      await api.patch(`/api/workspaces/${activeWorkspace.id}`, {
        timezone: wsTz,
        xMonthlyBudgetCents: Number.isFinite(budgetCents) ? budgetCents : 0,
      });
      onToast('Settings saved.', 'success');
      onWorkspacesChanged();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Save failed.', 'error');
    }
  };

  const takeSnapshot = async () => {
    try {
      const r = await api.post<{ snapshot: { filename: string; sizeBytes: number } }>('/api/backups/snapshot');
      onToast(`Backup created (${formatBytes(r.snapshot.sizeBytes)}).`, 'success');
      loadAux();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Snapshot failed.', 'error');
    }
  };

  const changePassword = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api.post('/api/auth/password', { currentPassword: curPw, newPassword: newPw });
      setCurPw('');
      setNewPw('');
      onToast('Password updated.', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Update failed.', 'error');
    }
  };

  return (
    <div>
      <div className="tabs">
        <button className={`tab-btn ${tab === 'general' ? 'active' : ''}`} onClick={() => setTab('general')}>
          General &amp; Security
        </button>
        <button className={`tab-btn ${tab === 'activity' ? 'active' : ''}`} onClick={() => setTab('activity')}>
          <Activity size={13} style={{ verticalAlign: -2, marginRight: 5 }} />Activity &amp; Retries
        </button>
        <button className={`tab-btn ${tab === 'backups' ? 'active' : ''}`} onClick={() => setTab('backups')}>
          <HardDrive size={13} style={{ verticalAlign: -2, marginRight: 5 }} />Backups &amp; Exports
        </button>
        <button className={`tab-btn ${tab === 'health' ? 'active' : ''}`} onClick={() => setTab('health')}>
          <Server size={13} style={{ verticalAlign: -2, marginRight: 5 }} />Server Health
        </button>
      </div>

      {tab === 'general' && (
        <div className="two-col">
          <form className="card" onSubmit={(e) => void saveGeneral(e)}>
            <h3 className="card-title mb-3">Scheduling Defaults</h3>
            <div className="field">
              <label>Timezone (DST-aware)</label>
              <select className="select" value={wsTz} onChange={(e) => setWsTz(e.target.value)}>
                {COMMON_TIMEZONES.map((tz) => (
                  <option key={tz} value={tz}>{tz}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>X / Twitter Monthly Spend Cap (USD)</label>
              <input type="number" min="0" step="0.50" className="input" value={wsXBudget} onChange={(e) => setWsXBudget(e.target.value)} />
              <span className="field-hint">
                Defaults to $0.00 to block accidental charges. Estimated this month ({activeWorkspace.currentMonthKey}):{' '}
                <strong>${(activeWorkspace.xSpentThisMonthMillicents / 100000).toFixed(3)}</strong>.
              </span>
            </div>
            <button className="btn btn-primary btn-sm" type="submit">Save Settings</button>
          </form>

          <form className="card" onSubmit={(e) => void changePassword(e)}>
            <h3 className="card-title mb-3">
              <Shield size={14} style={{ verticalAlign: -2, marginRight: 6 }} />Change Password
            </h3>
            <div className="field">
              <label>Current Password</label>
              <input type="password" className="input" required value={curPw} onChange={(e) => setCurPw(e.target.value)} />
            </div>
            <div className="field">
              <label>New Password (10+ characters)</label>
              <input type="password" className="input" required minLength={10} value={newPw} onChange={(e) => setNewPw(e.target.value)} />
            </div>
            <button className="btn btn-sm" type="submit">Update Password</button>
          </form>
        </div>
      )}

      {tab === 'activity' && <ActivityPage workspace={activeWorkspace} onToast={onToast} />}

      {tab === 'backups' && (
        <div className="card">
          <div className="card-header">
            <div>
              <h3 className="card-title">Exports &amp; Hot SQLite Snapshots</h3>
              <p className="card-sub">OAuth tokens are excluded from JSON exports. Back up your .env ENCRYPTION_KEY separately.</p>
            </div>
            <button className="btn btn-primary btn-sm" onClick={() => void takeSnapshot()}>Create Snapshot</button>
          </div>
          <div className="row mb-3">
            <a className="btn btn-sm" href={`/api/exports/workspace.json?workspaceId=${encodeURIComponent(activeWorkspace.id)}`}>
              <Download size={12} /> JSON Export
            </a>
            <a className="btn btn-sm" href={`/api/exports/posts.csv?workspaceId=${encodeURIComponent(activeWorkspace.id)}`}>
              <Download size={12} /> Posts CSV
            </a>
            <a className="btn btn-sm" href={`/api/exports/analytics.csv?workspaceId=${encodeURIComponent(activeWorkspace.id)}`}>
              <Download size={12} /> Analytics CSV
            </a>
          </div>
          {snapshots.length > 0 && (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr><th>Snapshot</th><th>Size</th><th /></tr>
                </thead>
                <tbody>
                  {snapshots.slice(0, 12).map((s) => (
                    <tr key={s.filename}>
                      <td className="mono" style={{ fontSize: 11.5 }}>{s.filename}</td>
                      <td className="muted">{formatBytes(s.sizeBytes)}</td>
                      <td style={{ textAlign: 'right' }}>
                        <a className="btn btn-sm" href={`/api/backups/download/${encodeURIComponent(s.filename)}`}>
                          <Download size={12} /> Download
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'health' && (
        <div className="card">
          <h3 className="card-title mb-3">Server Health &amp; Resource Footprint</h3>
          {health ? (
            <div className="table-wrap">
              <table className="table">
                <tbody>
                  <tr><td className="muted">Status</td><td><span className="pill pill-green">{health.status}</span></td></tr>
                  <tr><td className="muted">RAM (RSS)</td><td><strong>{health.memoryRssMb} MB</strong></td></tr>
                  <tr><td className="muted">JS Heap</td><td>{health.heapUsedMb} MB</td></tr>
                  <tr><td className="muted">Uptime</td><td>{Math.floor(health.uptimeSec / 60)}m {health.uptimeSec % 60}s</td></tr>
                  <tr><td className="muted">Scheduler</td><td>{health.schedulerEnabled ? 'Active' : 'Disabled'}</td></tr>
                  <tr><td className="muted">Last Heartbeat</td><td className="mono" style={{ fontSize: 11.5 }}>{health.schedulerLastHeartbeat || '—'}</td></tr>
                </tbody>
              </table>
            </div>
          ) : (
            <div className="muted">Loading…</div>
          )}
        </div>
      )}
    </div>
  );
}
