import { useState, useEffect, useCallback, Fragment } from 'react';
import { RefreshCw, Download, ExternalLink, Clock } from 'lucide-react';
import { api } from '../api';
import type { AnalyticsSummary, Workspace } from '../types';
import { PlatformBadge } from '../components/PlatformBadge';

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function EngagementChart({ series }: { series: AnalyticsSummary['timeSeries'] }) {
  if (series.length === 0) {
    return <div className="empty-state">No engagement snapshots synced yet for this period.</div>;
  }
  const maxVal = Math.max(10, ...series.map((s) => s.engagement));
  const w = 680;
  const h = 190;
  const pad = 28;
  const barW = Math.max(6, Math.min(34, (w - pad * 2) / Math.max(1, series.length) - 4));

  return (
    <svg viewBox={`0 0 ${w} ${h}`} style={{ width: '100%', height: 'auto', display: 'block' }} role="img" aria-label="Engagement trend chart">
      {[0, 0.5, 1].map((frac) => {
        const y = h - pad - frac * (h - pad * 2);
        return (
          <g key={frac}>
            <line x1={pad} x2={w - pad} y1={y} y2={y} stroke="#E3E6EE" strokeDasharray={frac === 0 ? '' : '3 3'} />
            <text x={4} y={y + 4} fontSize={10} fill="#848DA2">{Math.round(maxVal * frac)}</text>
          </g>
        );
      })}
      {series.map((pt, i) => {
        const x = pad + (i * (w - pad * 2)) / Math.max(1, series.length) + 2;
        const bh = (pt.engagement / maxVal) * (h - pad * 2);
        const y = h - pad - bh;
        return (
          <g key={pt.date}>
            <rect x={x} y={y} width={barW} height={Math.max(2, bh)} rx={3} fill="#2334D0" opacity={0.85}>
              <title>{`${pt.date}: ${pt.engagement} engagement score, ${pt.views} views`}</title>
            </rect>
            {(series.length <= 12 || i % Math.ceil(series.length / 8) === 0) && (
              <text x={x + barW / 2} y={h - 8} textAnchor="middle" fontSize={9.5} fill="#848DA2">
                {pt.date.slice(5)}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

export function AnalyticsPage({
  workspace,
  onToast,
}: {
  workspace: Workspace;
  onToast: (msg: string, kind?: 'success' | 'error' | 'info') => void;
}) {
  const [days, setDays] = useState(30);
  const [data, setData] = useState<AnalyticsSummary | null>(null);
  const [syncing, setSyncing] = useState(false);

  const load = useCallback(() => {
    api
      .get<AnalyticsSummary>(`/api/analytics?workspaceId=${encodeURIComponent(workspace.id)}&days=${days}`)
      .then(setData)
      .catch((err) => onToast(err instanceof Error ? err.message : 'Failed to load analytics.', 'error'));
  }, [workspace.id, days, onToast]);

  useEffect(() => {
    load();
  }, [load]);

  const handleSync = async () => {
    setSyncing(true);
    try {
      const r = await api.post<{ syncedRecords: number }>('/api/analytics/sync', { workspaceId: workspace.id });
      onToast(`Synced ${r.syncedRecords} metric snapshot(s) from free official APIs.`, 'success');
      load();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Sync failed.', 'error');
    } finally {
      setSyncing(false);
    }
  };

  const t = data?.totals;

  return (
    <div>
      <div className="row-between mb-3">
        <div className="row">
          <select className="select" style={{ width: 135 }} value={days} onChange={(e) => setDays(Number(e.target.value))}>
            <option value={7}>Last 7 days</option>
            <option value={30}>Last 30 days</option>
            <option value={90}>Last 90 days</option>
            <option value={365}>Last 12 months</option>
          </select>
          <span className="faint" style={{ fontSize: 12 }}>
            Only free official API metrics are queried (X reads skipped when spend cap is $0).
          </span>
        </div>
        <div className="row">
          <a className="btn btn-sm" href={`/api/exports/analytics.csv?workspaceId=${encodeURIComponent(workspace.id)}`}>
            <Download size={13} /> Export CSV
          </a>
          <button className="btn btn-sm btn-primary" disabled={syncing} onClick={() => void handleSync()}>
            <RefreshCw size={13} /> {syncing ? 'Syncing…' : 'Sync Analytics'}
          </button>
        </div>
      </div>

      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">Total Engagement Score</div>
          <div className="kpi-value">{(t?.engagementTotal ?? 0).toLocaleString()}</div>
          <div className="kpi-sub">Likes + 2×(comments, shares, saves) + clicks</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Views / Impressions</div>
          <div className="kpi-value">{(t?.views || t?.impressions || 0).toLocaleString()}</div>
          <div className="kpi-sub">{t?.postsTracked ?? 0} tracked posts</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Likes / Reactions</div>
          <div className="kpi-value">{(t?.likes ?? 0).toLocaleString()}</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Comments / Replies</div>
          <div className="kpi-value">{(t?.comments ?? 0).toLocaleString()}</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-label">Shares / Saves</div>
          <div className="kpi-value">{((t?.shares ?? 0) + (t?.saves ?? 0)).toLocaleString()}</div>
        </div>
      </div>

      <div className="two-col mb-3">
        <div className="card">
          <div className="card-header">
            <h3 className="card-title">Engagement Trend</h3>
          </div>
          <EngagementChart series={data?.timeSeries ?? []} />
        </div>

        <div className="card">
          <div className="card-header">
            <h3 className="card-title">By Platform</h3>
          </div>
          {(data?.byPlatform.length ?? 0) === 0 ? (
            <div className="empty-state">Connect accounts and click &ldquo;Sync Analytics&rdquo;.</div>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Platform</th>
                    <th>Followers</th>
                    <th>Posts</th>
                    <th>Engagement</th>
                  </tr>
                </thead>
                <tbody>
                  {data!.byPlatform.map((bp) => (
                    <tr key={bp.platform}>
                      <td><PlatformBadge platform={bp.platform} size="sm" showName /></td>
                      <td>{bp.latestFollowers !== null ? bp.latestFollowers.toLocaleString() : '—'}</td>
                      <td>{bp.postsTracked}</td>
                      <td><strong>{bp.engagement.toLocaleString()}</strong></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Best Time to Post Heatmap */}
      <div className="card mb-3">
        <div className="card-header">
          <div>
            <h3 className="card-title"><Clock size={14} style={{ verticalAlign: -2, marginRight: 6 }} />Recommended Posting Times</h3>
            <p className="card-sub">{data?.bestTimes.note}</p>
          </div>
          <span className={`pill ${data?.bestTimes.dataBacked ? 'pill-green' : 'pill-amber'}`}>
            {data?.bestTimes.dataBacked ? 'Data-Backed' : 'Baseline Heuristic'}
          </span>
        </div>

        <div className="row mb-3">
          {data?.bestTimes.topSlots.map((slot) => (
            <span key={`${slot.weekday}-${slot.hour}`} className="pill pill-blue">
              {slot.label} · {slot.score}%
            </span>
          ))}
        </div>

        <div className="heatmap-wrap">
          <div className="heatmap-grid">
            <div />
            {Array.from({ length: 24 }, (_, h) => (
              <div key={h} className="faint" style={{ textAlign: 'center', fontSize: 9.5 }}>
                {h % 3 === 0 ? `${h}h` : ''}
              </div>
            ))}
            {DOW.map((day, wd) => (
              <Fragment key={`row-${wd}`}>
                <div className="muted" style={{ fontWeight: 600, fontSize: 11 }}>{day}</div>
                {Array.from({ length: 24 }, (_, h) => {
                  const cell = data?.bestTimes.heatmap.find((c) => c.weekday === wd && c.hour === h);
                  const score = cell?.score ?? 0;
                  const alpha = score === 0 ? 0.05 : 0.12 + (score / 100) * 0.85;
                  return (
                    <div
                      key={`${wd}-${h}`}
                      className="hm-cell"
                      style={{ background: `rgba(35, 52, 208, ${alpha.toFixed(2)})` }}
                      title={`${day} ${h}:00 (${data?.bestTimes.timezone}) — Score ${score}%${cell?.sampleCount ? ` (${cell.sampleCount} posts)` : ''}`}
                    />
                  );
                })}
              </Fragment>
            ))}
          </div>
        </div>
      </div>

      {/* Top Posts */}
      {(data?.topPosts.length ?? 0) > 0 && (
        <div className="card">
          <div className="card-header">
            <h3 className="card-title">Top Performing Posts</h3>
          </div>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Platform</th>
                  <th>Post</th>
                  <th>Views</th>
                  <th>Likes</th>
                  <th>Comments</th>
                  <th>Shares</th>
                  <th>Score</th>
                </tr>
              </thead>
              <tbody>
                {data!.topPosts.map((tp) => (
                  <tr key={`${tp.platform}-${tp.remotePostId}`}>
                    <td><PlatformBadge platform={tp.platform} size="xs" showName /></td>
                    <td style={{ maxWidth: 280 }}>
                      <div style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {tp.preview || tp.remotePostId}
                      </div>
                      {tp.remotePostUrl && (
                        <a href={tp.remotePostUrl} target="_blank" rel="noreferrer" style={{ fontSize: 11 }}>
                          View post <ExternalLink size={10} />
                        </a>
                      )}
                    </td>
                    <td>{tp.views.toLocaleString()}</td>
                    <td>{tp.likes.toLocaleString()}</td>
                    <td>{tp.comments.toLocaleString()}</td>
                    <td>{tp.shares.toLocaleString()}</td>
                    <td><strong>{tp.engagement.toLocaleString()}</strong></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
