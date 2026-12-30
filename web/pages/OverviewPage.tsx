import { AlertTriangle, Calendar, Plus, ArrowRight, Link2 } from 'lucide-react';
import type { PageRoute, PlatformInfo, Workspace } from '../types';
import { formatBytes, formatUtcInTz } from '../utils/time';
import { PlatformBadge, StatusPill, TierPill } from '../components/PlatformBadge';

export interface OverviewData {
  counts: {
    scheduled: number;
    drafts: number;
    published: number;
    failed: number;
    manualRequired: number;
    connectedAccounts: number;
    mediaCount: number;
    mediaBytes: number;
  };
  expiringAccounts: Array<{ id: string; platform: string; display_name: string; status: string; token_expires_at: string | null }>;
  upcoming: Array<{ id: string; title: string; base_content: string; scheduled_at_utc: string; scheduled_local_iso: string; scheduled_timezone: string; status: string }>;
}

export function OverviewPage({
  workspace,
  data,
  platforms,
  onNavigate,
  onCompose,
}: {
  workspace: Workspace;
  data: OverviewData | null;
  platforms: PlatformInfo[];
  onNavigate: (r: PageRoute) => void;
  onCompose: () => void;
}) {
  const c = data?.counts ?? {
    scheduled: 0,
    drafts: 0,
    published: 0,
    failed: 0,
    manualRequired: 0,
    connectedAccounts: 0,
    mediaCount: 0,
    mediaBytes: 0,
  };

  return (
    <div>
      {c.failed > 0 && (
        <div className="alert alert-red">
          <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 1 }} />
          <div style={{ flex: 1 }}>
            <strong>{c.failed} post(s) failed or partially failed</strong> in {workspace.name}.
            <button className="btn btn-sm" style={{ marginLeft: 10 }} onClick={() => onNavigate('activity')}>
              Inspect &amp; Retry
            </button>
          </div>
        </div>
      )}

      {(data?.expiringAccounts.length ?? 0) > 0 && (
        <div className="alert alert-amber">
          <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 1 }} />
          <div style={{ flex: 1 }}>
            <strong>{data!.expiringAccounts.length} account token(s) need attention:</strong>{' '}
            {data!.expiringAccounts.map((a) => `${a.display_name} (${a.status})`).join(', ')}.
            <button className="btn btn-sm" style={{ marginLeft: 10 }} onClick={() => onNavigate('accounts')}>
              Manage Accounts
            </button>
          </div>
        </div>
      )}

      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">Scheduled Posts</div>
          <div className="kpi-value">{c.scheduled}</div>
          <div className="kpi-sub">Unlimited queue</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Published</div>
          <div className="kpi-value" style={{ color: 'var(--green)' }}>{c.published}</div>
          <div className="kpi-sub">All-time in workspace</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Drafts &amp; Handoffs</div>
          <div className="kpi-value">{c.drafts + c.manualRequired}</div>
          <div className="kpi-sub">{c.drafts} drafts · {c.manualRequired} manual Reddit</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Connected Accounts</div>
          <div className="kpi-value">{c.connectedAccounts}</div>
          <div className="kpi-sub">No account limits</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Media Library</div>
          <div className="kpi-value">{c.mediaCount}</div>
          <div className="kpi-sub">{formatBytes(c.mediaBytes)} (deduplicated)</div>
        </div>
      </div>

      <div className="two-col">
        <div className="card">
          <div className="card-header">
            <div>
              <h3 className="card-title">Upcoming Queue</h3>
              <p className="card-sub">Next scheduled posts in {workspace.timezone}</p>
            </div>
            <div className="row">
              <button className="btn btn-sm" onClick={() => onNavigate('calendar')}>
                <Calendar size={13} /> Calendar
              </button>
              <button className="btn btn-sm btn-primary" onClick={onCompose}>
                <Plus size={13} /> Compose
              </button>
            </div>
          </div>

          {(data?.upcoming.length ?? 0) === 0 ? (
            <div className="empty-state">
              <p>No upcoming posts scheduled for {workspace.name}.</p>
              <button className="btn btn-primary btn-sm" onClick={onCompose}>
                Schedule your first post
              </button>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Post</th>
                    <th>Scheduled ({workspace.timezone})</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {data!.upcoming.map((p) => (
                    <tr key={p.id}>
                      <td style={{ maxWidth: 320 }}>
                        <div style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {p.title || p.base_content.slice(0, 60) || 'Untitled'}
                        </div>
                      </td>
                      <td className="muted">{formatUtcInTz(p.scheduled_at_utc, workspace.timezone)}</td>
                      <td><StatusPill status={p.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="card">
          <div className="card-header">
            <div>
              <h3 className="card-title">Platform Readiness</h3>
              <p className="card-sub">Honest API access &amp; cost status</p>
            </div>
            <button className="btn btn-sm btn-ghost" onClick={() => onNavigate('accounts')}>
              Configure <ArrowRight size={13} />
            </button>
          </div>
          <div className="table-wrap">
            <table className="table">
              <tbody>
                {platforms.map((p) => (
                  <tr key={p.id}>
                    <td>
                      <PlatformBadge platform={p.id} size="sm" showName />
                    </td>
                    <td><TierPill tier={p.supportTier} label={p.tierLabel} /></td>
                    <td style={{ textAlign: 'right' }}>
                      {p.configured ? (
                        <span className="pill pill-green"><Link2 size={11} /> Keys Set</span>
                      ) : (
                        <span className="faint" style={{ fontSize: 11 }}>Setup needed</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
