import { useState } from 'react';
import { Plus, Copy, ExternalLink, Repeat, Trash2, Upload, FileText } from 'lucide-react';
import { api } from '../api';
import type { PostRecord, PostTemplate, RecurrenceRule, Workspace } from '../types';
import { formatUtcInTz } from '../utils/time';
import { parseCsvLine } from '../utils/validation';
import { PlatformBadge, StatusPill } from '../components/PlatformBadge';

export function PostsPage({
  workspace,
  posts,
  templates,
  recurrences,
  onEditPost,
  onCompose,
  onUseTemplate,
  onChanged,
  onToast,
}: {
  workspace: Workspace;
  posts: PostRecord[];
  templates: PostTemplate[];
  recurrences: RecurrenceRule[];
  onEditPost: (post: PostRecord) => void;
  onCompose: () => void;
  onUseTemplate: (tpl: PostTemplate) => void;
  onChanged: () => void;
  onToast: (msg: string, kind?: 'success' | 'error' | 'info') => void;
}) {
  const [tab, setTab] = useState<'all' | 'scheduled' | 'draft' | 'published' | 'failed' | 'templates' | 'recurring'>('all');
  const [query, setQuery] = useState('');
  const [showBulk, setShowBulk] = useState(false);
  const [csvText, setCsvText] = useState(
    'title,content,link,hashtags,scheduledLocalIso,platforms,subreddit,flair\nSample Post,"Draft copy here",https://themoralcoalition.org,"#Ethics #Civic",2026-12-31T12:00,"bluesky;threads",,'
  );

  const filteredPosts = posts.filter((p) => {
    if (tab === 'failed' && !['failed', 'partial'].includes(p.status) && !p.targets.some((t) => t.status === 'manual_required')) {
      return false;
    } else if (['scheduled', 'draft', 'published'].includes(tab) && p.status !== tab) {
      return false;
    }
    if (query.trim()) {
      const q = query.toLowerCase();
      return p.title.toLowerCase().includes(q) || p.baseContent.toLowerCase().includes(q);
    }
    return true;
  });

  const handleDuplicate = async (postId: string) => {
    try {
      await api.post(`/api/posts/${postId}/duplicate`);
      onToast('Post duplicated to drafts.', 'success');
      onChanged();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to duplicate.', 'error');
    }
  };

  const handleRedditHandoff = async (postId: string) => {
    try {
      const res = await api.get<{
        handoff: { submitUrl: string; title: string; body: string; subreddit: string; flairText: string };
      }>(`/api/posts/${postId}/reddit-handoff`);
      const textToCopy = `${res.handoff.title}\n\n${res.handoff.body}`;
      try {
        await navigator.clipboard.writeText(textToCopy);
        onToast('Copied Reddit title & body to clipboard! Opening reddit.com/submit…', 'info');
      } catch {
        onToast('Opening Reddit submit page…', 'info');
      }
      window.open(res.handoff.submitUrl, '_blank', 'noopener,noreferrer');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to build Reddit handoff.', 'error');
    }
  };

  const handleBulkImport = async () => {
    const lines = csvText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length < 2) {
      onToast('Include a header row and at least one post row.', 'error');
      return;
    }
    const items = lines.slice(1).map((line) => {
      const [title, content, link, hashtags, scheduledLocalIso, plats, subreddit, flairText] = parseCsvLine(line);
      return {
        title: title || '',
        content: content || '',
        link: link || '',
        hashtags: hashtags ? hashtags.split(/\s+/).filter(Boolean) : [],
        scheduledLocalIso: scheduledLocalIso || '',
        platforms: plats ? plats.split(/[;|]/).map((p) => p.trim()).filter(Boolean) : [],
        subreddit: subreddit || undefined,
        flairText: flairText || undefined,
      };
    });
    try {
      const res = await api.post<{ createdCount: number; errors: Array<{ row: number; message: string }> }>('/api/posts/bulk', {
        workspaceId: workspace.id,
        timezone: workspace.timezone,
        items,
      });
      onToast(
        `Scheduled ${res.createdCount} post(s).${res.errors.length ? ` Skipped ${res.errors.length} invalid row(s).` : ''}`,
        res.errors.length ? 'info' : 'success'
      );
      setShowBulk(false);
      onChanged();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Bulk import failed.', 'error');
    }
  };

  const toggleRecurrence = async (r: RecurrenceRule) => {
    try {
      await api.patch(`/api/recurrences/${r.id}`, { active: !r.active });
      onToast(r.active ? 'Series paused.' : 'Series resumed.', 'success');
      onChanged();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Update failed.', 'error');
    }
  };

  return (
    <div>
      <div className="row-between mb-3">
        <div className="tabs" style={{ marginBottom: 0, borderBottom: 'none' }}>
          {(['all', 'scheduled', 'draft', 'published', 'failed', 'templates', 'recurring'] as const).map((t) => (
            <button
              key={t}
              className={`tab-btn ${tab === t ? 'active' : ''}`}
              onClick={() => setTab(t)}
              style={{ textTransform: 'capitalize' }}
            >
              {t === 'failed' ? 'Needs Attention' : t}
            </button>
          ))}
        </div>
        <div className="row">
          <button className="btn btn-sm" onClick={() => setShowBulk(true)}>
            <Upload size={13} /> Bulk CSV Schedule
          </button>
          <button className="btn btn-sm btn-primary" onClick={onCompose}>
            <Plus size={13} /> New Post
          </button>
        </div>
      </div>

      {tab === 'templates' ? (
        <div className="grid-auto">
          {templates.length === 0 ? (
            <div className="card empty-state">
              <FileText size={24} className="faint" />
              <p>No reusable templates yet. Click &ldquo;Template&rdquo; inside the Post Composer to save one.</p>
            </div>
          ) : (
            templates.map((tpl) => (
              <div key={tpl.id} className="card">
                <div className="row-between mb-3">
                  <strong style={{ fontSize: 14 }}>{tpl.name}</strong>
                  <button
                    className="icon-btn"
                    title="Delete template"
                    onClick={async () => {
                      await api.del(`/api/templates/${tpl.id}`);
                      onToast('Template deleted.', 'success');
                      onChanged();
                    }}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
                <p className="muted" style={{ fontSize: 12.5, margin: '0 0 10px' }}>
                  {tpl.baseContent.slice(0, 140) || tpl.baseTitle}
                </p>
                <div className="row-between">
                  <div className="row" style={{ gap: 3 }}>
                    {tpl.targetPlatforms.map((pid) => (
                      <PlatformBadge key={pid} platform={pid} size="xs" />
                    ))}
                  </div>
                  <button className="btn btn-sm btn-primary" onClick={() => onUseTemplate(tpl)}>
                    Use Template
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      ) : tab === 'recurring' ? (
        <div className="card">
          {recurrences.length === 0 ? (
            <div className="empty-state">
              <Repeat size={24} className="faint" />
              <p>No recurring post series yet. Toggle &ldquo;Recurring&rdquo; in the Post Composer to automate repeating content.</p>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Series Name</th>
                    <th>Schedule</th>
                    <th>Timezone</th>
                    <th>Queued</th>
                    <th>Status</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {recurrences.map((r) => (
                    <tr key={r.id}>
                      <td><strong>{r.name}</strong></td>
                      <td style={{ textTransform: 'capitalize' }}>
                        {r.frequency} at {r.timeOfDay}
                      </td>
                      <td className="muted">{r.timezone}</td>
                      <td>{r.generatedCount} generated</td>
                      <td><StatusPill status={r.active ? 'scheduled' : 'paused'} /></td>
                      <td style={{ textAlign: 'right' }}>
                        <div className="row" style={{ justifyContent: 'flex-end' }}>
                          <button className="btn btn-sm" onClick={() => void toggleRecurrence(r)}>
                            {r.active ? 'Pause' : 'Resume'}
                          </button>
                          <button
                            className="btn btn-sm btn-danger"
                            onClick={async () => {
                              if (!window.confirm('Delete this recurring series? (Already queued posts stay intact.)')) return;
                              await api.del(`/api/recurrences/${r.id}`);
                              onChanged();
                            }}
                          >
                            Delete
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
        <div className="card">
          <div className="row-between mb-3">
            <input
              className="input"
              style={{ maxWidth: 320 }}
              placeholder="Search titles or captions…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <span className="faint">{filteredPosts.length} post(s)</span>
          </div>
          {filteredPosts.length === 0 ? (
            <div className="empty-state">No posts match this filter.</div>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Post</th>
                    <th>Platforms</th>
                    <th>Scheduled</th>
                    <th>Status</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {filteredPosts.map((p) => {
                    const hasReddit = p.targets.some((t) => t.platform === 'reddit');
                    return (
                      <tr key={p.id}>
                        <td style={{ maxWidth: 340 }}>
                          <div style={{ fontWeight: 600, cursor: 'pointer' }} onClick={() => onEditPost(p)}>
                            {p.title || p.baseContent.slice(0, 65) || 'Untitled'}
                          </div>
                          <div className="faint" style={{ fontSize: 11.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {p.baseContent.slice(0, 90)}
                          </div>
                        </td>
                        <td>
                          <div className="row" style={{ gap: 4 }}>
                            {p.targets.map((t, i) => (
                              <PlatformBadge key={`${t.platform}-${i}`} platform={t.platform} size="xs" />
                            ))}
                          </div>
                        </td>
                        <td className="muted">
                          {p.scheduledAtUtc ? formatUtcInTz(p.scheduledAtUtc, workspace.timezone) : 'Draft'}
                        </td>
                        <td>
                          <StatusPill
                            status={
                              p.targets.some((t) => t.status === 'manual_required') && p.status === 'scheduled'
                                ? 'manual_required'
                                : p.status
                            }
                          />
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          <div className="row" style={{ justifyContent: 'flex-end' }}>
                            {hasReddit && (
                              <button
                                className="btn btn-sm"
                                title="Copy Reddit content and open reddit.com/submit"
                                onClick={() => void handleRedditHandoff(p.id)}
                              >
                                <ExternalLink size={12} /> Reddit Submit
                              </button>
                            )}
                            <button className="btn btn-sm" onClick={() => onEditPost(p)}>Edit</button>
                            <button className="icon-btn" title="Duplicate to draft" onClick={() => void handleDuplicate(p.id)}>
                              <Copy size={14} />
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
      )}

      {showBulk && (
        <div className="modal-backdrop" onClick={() => setShowBulk(false)}>
          <div className="modal modal-sm" style={{ width: 'min(700px, 100%)' }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3 className="card-title">Bulk Schedule via CSV</h3>
              <button className="btn btn-sm btn-ghost" onClick={() => setShowBulk(false)}>Close</button>
            </div>
            <div className="modal-body">
              <p className="muted" style={{ fontSize: 12.5, marginTop: 0 }}>
                Separate multiple platforms with semicolons (e.g. <code>bluesky;threads;linkedin</code>).
                Timestamps use workspace timezone (<strong>{workspace.timezone}</strong>). Up to 500 rows per batch; unlimited total posts.
              </p>
              <textarea
                className="textarea mono"
                style={{ minHeight: 200 }}
                value={csvText}
                onChange={(e) => setCsvText(e.target.value)}
              />
            </div>
            <div className="modal-foot">
              <button className="btn" onClick={() => setShowBulk(false)}>Cancel</button>
              <button className="btn btn-primary" onClick={() => void handleBulkImport()}>Import &amp; Schedule</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
