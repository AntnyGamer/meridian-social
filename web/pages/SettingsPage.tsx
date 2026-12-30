import { useState, useEffect, type FormEvent } from 'react';
import { Download, HardDrive, Shield, Plus, Server } from 'lucide-react';
import { api } from '../api';
import type { Workspace } from '../types';
import { COMMON_TIMEZONES, formatBytes } from '../utils/time';

interface HealthInfo {
  status: string;
  uptimeSec: number;
  memoryRssMb: number;
  heapUsedMb: number;
  schedulerEnabled: boolean;
  schedulerLastHeartbeat: string | null;
}

export function SettingsPage({
  workspaces,
  activeWorkspace,
  onWorkspacesChanged,
  onToast,
}: {
  workspaces: Workspace[];
  activeWorkspace: Workspace;
  onWorkspacesChanged: () => void;
  onToast: (msg: string, kind?: 'success' | 'error' | 'info') => void;
}) {
  const [wsName, setWsName] = useState(activeWorkspace.name);
  const [wsTz, setWsTz] = useState(activeWorkspace.timezone);
  const [wsXBudget, setWsXBudget] = useState((activeWorkspace.xMonthlyBudgetCents / 100).toFixed(2));
  const [newWsName, setNewWsName] = useState('');
  const [snapshots, setSnapshots] = useState<Array<{ filename: string; sizeBytes: number; createdAt: string }>>([]);
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [curPw, setCurPw] = useState('');
  const [newPw, setNewPw] = useState('');

  useEffect(() => {
    setWsName(activeWorkspace.name);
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

  const saveWorkspace = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const budgetCents = Math.max(0, Math.round(Number.parseFloat(wsXBudget || '0') * 100));
      await api.patch(`/api/workspaces/${activeWorkspace.id}`, {
        name: wsName,
        timezone: wsTz,
        xMonthlyBudgetCents: Number.isFinite(budgetCents) ? budgetCents : 0,
      });
      onToast('Workspace settings saved.', 'success');
      onWorkspacesChanged();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Save failed.', 'error');
    }
  };

  const createWorkspace = async (e: FormEvent) => {
    e.preventDefault();
    if (!newWsName.trim()) return;
    try {
      await api.post('/api/workspaces', { name: newWsName.trim(), timezone: activeWorkspace.timezone });
      setNewWsName('');
      onToast('Workspace created.', 'success');
      onWorkspacesChanged();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed.', 'error');
    }
  };

  const takeSnapshot = async () => {
    try {
      const r = await api.post<{ snapshot: { filename: string; sizeBytes: number } }>('/api/backups/snapshot');
      onToast(`Created hot backup ${r.snapshot.filename} (${formatBytes(r.snapshot.sizeBytes)}).`, 'success');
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
      onToast('Password updated and other sessions revoked.', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Password update failed.', 'error');
    }
  };

  return (
    <div className="two-col">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <form className="card" onSubmit={(e) => void saveWorkspace(e)}>
          <div className="card-header">
            <h3 className="card-title">Workspace Settings: {activeWorkspace.name}</h3>
          </div>
          <div className="field">
            <label>Workspace Name</label>
            <input className="input" value={wsName} onChange={(e) => setWsName(e.target.value)} />
          </div>
          <div className="field">
            <label>Default Timezone (IANA / DST-aware)</label>
            <select className="select" value={wsTz} onChange={(e) => setWsTz(e.target.value)}>
              {COMMON_TIMEZONES.map((tz) => (
                <option key={tz} value={tz}>{tz}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>X / Twitter Monthly API Spend Cap (USD)</label>
            <input
              type="number"
              min="0"
              step="0.50"
              className="input"
              value={wsXBudget}
              onChange={(e) => setWsXBudget(e.target.value)}
            />
            <span className="field-hint">
              Defaults to $0.00 to prevent accidental charges. Estimated spend this month ({activeWorkspace.currentMonthKey}):{' '}
              <strong>${(activeWorkspace.xSpentThisMonthMillicents / 100000).toFixed(3)}</strong>.
            </span>
          </div>
          <button className="btn btn-primary btn-sm" type="submit">Save Workspace</button>
        </form>

        <form className="card" onSubmit={(e) => void createWorkspace(e)}>
          <h3 className="card-title mb-3">Add Workspace ({workspaces.length} active)</h3>
          <div className="row" style={{ flexWrap: 'nowrap' }}>
            <input
              className="input"
              placeholder="e.g. Campaign Microsite"
              value={newWsName}
              onChange={(e) => setNewWsName(e.target.value)}
            />
            <button className="btn btn-sm" type="submit"><Plus size={13} /> Add</button>
          </div>
        </form>

        <form className="card" onSubmit={(e) => void changePassword(e)}>
          <div className="card-header">
            <h3 className="card-title"><Shield size={14} style={{ verticalAlign: -2, marginRight: 6 }} />Change Password</h3>
          </div>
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

      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div className="card">
          <div className="card-header">
            <div>
              <h3 className="card-title"><HardDrive size={14} style={{ verticalAlign: -2, marginRight: 6 }} />Exports &amp; Hot Backups</h3>
              <p className="card-sub">Tokens are excluded from JSON exports. Back up .env separately in a password manager.</p>
            </div>
            <button className="btn btn-primary btn-sm" onClick={() => void takeSnapshot()}>Create Snapshot</button>
          </div>
          <div className="row mb-3">
            <a className="btn btn-sm" href={`/api/exports/workspace.json?workspaceId=${encodeURIComponent(activeWorkspace.id)}`}>
              <Download size={12} /> Workspace JSON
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
                  {snapshots.slice(0, 10).map((s) => (
                    <tr key={s.filename}>
                      <td className="mono" style={{ fontSize: 11 }}>{s.filename}</td>
                      <td className="muted">{formatBytes(s.sizeBytes)}</td>
                      <td style={{ textAlign: 'right' }}>
                        <a className="btn btn-sm" href={`/api/backups/download/${encodeURIComponent(s.filename)}`}>
                          <Download size={11} />
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="card">
          <div className="card-header">
            <h3 className="card-title"><Server size={14} style={{ verticalAlign: -2, marginRight: 6 }} />Server Health &amp; Footprint</h3>
          </div>
          {health ? (
            <div className="table-wrap">
              <table className="table">
                <tbody>
                  <tr><td className="muted">Status</td><td><span className="pill pill-green">{health.status}</span></td></tr>
                  <tr><td className="muted">Process RAM (RSS)</td><td><strong>{health.memoryRssMb} MB</strong> <span className="faint">(target &lt; 150 MB on OCI ARM 12 GB)</span></td></tr>
                  <tr><td className="muted">JS Heap Used</td><td>{health.heapUsedMb} MB</td></tr>
                  <tr><td className="muted">Uptime</td><td>{Math.floor(health.uptimeSec / 60)}m {health.uptimeSec % 60}s</td></tr>
                  <tr><td className="muted">Background Scheduler</td><td>{health.schedulerEnabled ? 'Active' : 'Disabled'}</td></tr>
                  <tr><td className="muted">Last Heartbeat</td><td className="mono" style={{ fontSize: 11 }}>{health.schedulerLastHeartbeat || '—'}</td></tr>
                </tbody>
              </table>
            </div>
          ) : (
            <div className="muted">Loading server stats…</div>
          )}
        </div>
      </div>
    </div>
  );
}
