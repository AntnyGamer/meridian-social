import { useState, useEffect, useCallback } from 'react';
import { RefreshCw, ExternalLink, CheckCircle2 } from 'lucide-react';
import { api } from '../api';
import type { PlatformId, Workspace } from '../types';
import { formatUtcInTz } from '../utils/time';
import { PlatformBadge, StatusPill } from '../components/PlatformBadge';

interface ActivityResponse {
  logs: Array<{ id: string; action: string; summary: string; created_at: string }>;
  history: Array<{
    id: string;
    post_id: string;
    platform: PlatformId;
    status: string;
    scheduled_at_utc: string | null;
    published_at_utc: string | null;
    attempts: number;
    max_attempts: number;
    next_retry_at_utc: string | null;
    remote_post_url: string | null;
    last_error_code: string | null;
    last_error_message: string | null;
    last_error_action: string | null;
    estimated_cost_millicents: number;
    post_title: string;
    post_preview: string;
    account_name: string | null;
  }>;
  attempts: Array<{
    id: string;
    post_target_id: string;
    attempt_number: number;
    started_at_utc: string;
    outcome: string;
    http_status: number | null;
    error_code: string | null;
    error_message: string | null;
    actionable_hint: string | null;
  }>;
}

export function ActivityPage({
  workspace,
  onToast,
}: {
  workspace: Workspace;
  onToast: (msg: string, kind?: 'success' | 'error' | 'info') => void;
}) {
  const [tab, setTab] = useState<'history' | 'attempts' | 'logs'>('history');
  const [data, setData] = useState<ActivityResponse | null>(null);

  const load = useCallback(() => {
    api
      .get<ActivityResponse>(`/api/activity?workspaceId=${encodeURIComponent(workspace.id)}`)
      .then(setData)
      .catch((err) => onToast(err instanceof Error ? err.message : 'Failed to load activity.', 'error'));
  }, [workspace.id, onToast]);

  useEffect(() => {
    load();
  }, [load]);

  const retryTarget = async (targetId: string) => {
    try {
      await api.post(`/api/targets/${targetId}/retry`);
      onToast('Target queued for immediate retry.', 'success');
      load();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Retry failed.', 'error');
    }
  };

  const markManualDone = async (targetId: string) => {
    const url = window.prompt('Optional live post URL (leave blank to skip):', '') || '';
    try {
      await api.post(`/api/targets/${targetId}/mark-published`, { url });
      onToast('Marked as published.', 'success');
      load();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Update failed.', 'error');
    }
  };

  return (
    <div>
      <div className="row-between mb-3">
        <div className="tabs" style={{ marginBottom: 0, borderBottom: 'none' }}>
          <button className={`tab-btn ${tab === 'history' ? 'active' : ''}`} onClick={() => setTab('history')}>
            Publishing History
          </button>
          <button className={`tab-btn ${tab === 'attempts' ? 'active' : ''}`} onClick={() => setTab('attempts')}>
            Retry Timeline
          </button>
          <button className={`tab-btn ${tab === 'logs' ? 'active' : ''}`} onClick={() => setTab('logs')}>
            Audit Log
          </button>
        </div>
        <button className="btn btn-sm" onClick={load}>
          <RefreshCw size={13} /> Refresh
        </button>
      </div>

      {tab === 'history' && (
        <div className="card">
          {(data?.history.length ?? 0) === 0 ? (
            <div className="empty-state">No publishing records yet.</div>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Platform</th>
                    <th>Post</th>
                    <th>Status</th>
                    <th>Attempts</th>
                    <th>Time ({workspace.timezone})</th>
                    <th>Diagnostics / Action</th>
                  </tr>
                </thead>
                <tbody>
                  {data!.history.map((h) => (
                    <tr key={h.id}>
                      <td><PlatformBadge platform={h.platform} size="sm" showName /></td>
                      <td style={{ maxWidth: 230 }}>
                        <div style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {h.post_title || h.post_preview?.slice(0, 50) || 'Untitled'}
                        </div>
                        <div className="faint" style={{ fontSize: 11 }}>{h.account_name || 'Manual / unassigned'}</div>
                      </td>
                      <td><StatusPill status={h.status} /></td>
                      <td className="muted">{h.attempts}/{h.max_attempts}</td>
                      <td className="muted" style={{ fontSize: 12 }}>
                        {formatUtcInTz(h.published_at_utc || h.scheduled_at_utc, workspace.timezone)}
                        {h.next_retry_at_utc && (
                          <div className="faint" style={{ fontSize: 11 }}>
                            Retry: {formatUtcInTz(h.next_retry_at_utc, workspace.timezone)}
                          </div>
                        )}
                      </td>
                      <td style={{ maxWidth: 310 }}>
                        {h.remote_post_url && (
                          <a href={h.remote_post_url} target="_blank" rel="noreferrer" className="btn btn-sm">
                            <ExternalLink size={12} /> View Live
                          </a>
                        )}
                        {h.last_error_message && (
                          <div style={{ fontSize: 11.5, color: 'var(--red)' }}>
                            <strong>{h.last_error_code}:</strong> {h.last_error_message}
                            {h.last_error_action && <div className="muted">{h.last_error_action}</div>}
                          </div>
                        )}
                        {['failed', 'blocked_budget'].includes(h.status) && (
                          <button className="btn btn-sm mt-2" onClick={() => void retryTarget(h.id)}>
                            <RefreshCw size={11} /> Retry Now
                          </button>
                        )}
                        {h.status === 'manual_required' && (
                          <button className="btn btn-sm mt-2" onClick={() => void markManualDone(h.id)}>
                            <CheckCircle2 size={11} /> Mark Published
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'attempts' && (
        <div className="card">
          {(data?.attempts.length ?? 0) === 0 ? (
            <div className="empty-state">No publish attempts recorded yet.</div>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Started</th>
                    <th>#</th>
                    <th>Outcome</th>
                    <th>HTTP</th>
                    <th>Details</th>
                  </tr>
                </thead>
                <tbody>
                  {data!.attempts.map((a) => (
                    <tr key={a.id}>
                      <td className="muted" style={{ fontSize: 12 }}>{formatUtcInTz(a.started_at_utc, workspace.timezone)}</td>
                      <td>{a.attempt_number}</td>
                      <td><StatusPill status={a.outcome === 'success' ? 'published' : a.outcome === 'manual_required' ? 'manual_required' : 'failed'} /></td>
                      <td className="mono">{a.http_status ?? '—'}</td>
                      <td style={{ fontSize: 12 }}>
                        {a.error_message || 'Succeeded cleanly.'}
                        {a.actionable_hint && <div className="muted">{a.actionable_hint}</div>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'logs' && (
        <div className="card">
          {(data?.logs.length ?? 0) === 0 ? (
            <div className="empty-state">No activity logs yet.</div>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Action</th>
                    <th>Summary</th>
                  </tr>
                </thead>
                <tbody>
                  {data!.logs.map((l) => (
                    <tr key={l.id}>
                      <td className="muted" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>
                        {formatUtcInTz(l.created_at, workspace.timezone)}
                      </td>
                      <td><span className="mono pill pill-slate">{l.action}</span></td>
                      <td>{l.summary}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
