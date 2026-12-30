import { useState, useEffect } from 'react';
import { X, Image as ImageIcon, AlertTriangle, Calendar, Repeat, BookmarkPlus, Send, Trash2 } from 'lucide-react';
import { api } from '../api';
import type {
  MediaAsset,
  PlatformId,
  PlatformInfo,
  PostRecord,
  PostTemplate,
  SocialAccount,
  Workspace,
} from '../types';
import { COMMON_TIMEZONES, getLocalIsoNowPlusHours } from '../utils/time';
import { effectiveCharCount, estimateXCostDollars } from '../utils/validation';
import { PlatformBadge, PLATFORM_META } from './PlatformBadge';
import { PostPreviewCard } from './PostPreviews';
import { MediaPickerModal } from './MediaPickerModal';

interface ComposerProps {
  workspace: Workspace;
  platforms: PlatformInfo[];
  accounts: SocialAccount[];
  media: MediaAsset[];
  templates: PostTemplate[];
  editingPost?: PostRecord | null;
  initialLocalIso?: string;
  initialTemplate?: PostTemplate | null;
  onMediaAdded: (assets: MediaAsset[]) => void;
  onSaved: (message: string) => void;
  onClose: () => void;
}

interface PerPlatformState {
  accountId: string | null;
  captionOverride: string;
  titleOverride: string;
  linkOverride: string;
  options: Record<string, unknown>;
}

const DEFAULT_SELECTED: PlatformId[] = ['bluesky', 'facebook', 'instagram', 'threads', 'linkedin'];

export function ComposerModal({
  workspace,
  platforms,
  accounts,
  media,
  templates,
  editingPost,
  initialLocalIso,
  initialTemplate,
  onMediaAdded,
  onSaved,
  onClose,
}: ComposerProps) {
  const [title, setTitle] = useState(editingPost?.title || initialTemplate?.baseTitle || '');
  const [baseContent, setBaseContent] = useState(editingPost?.baseContent || initialTemplate?.baseContent || '');
  const [baseLink, setBaseLink] = useState(editingPost?.baseLink || initialTemplate?.baseLink || '');
  const [hashtagsRaw, setHashtagsRaw] = useState(
    (editingPost?.hashtags || initialTemplate?.hashtags || []).join(' ')
  );
  const [mediaIds, setMediaIds] = useState<string[]>(
    editingPost?.mediaIds || initialTemplate?.mediaIds || []
  );
  const [timezone, setTimezone] = useState(editingPost?.scheduledTimezone || workspace.timezone);
  const [scheduledLocalIso, setScheduledLocalIso] = useState(
    editingPost?.scheduledLocalIso || initialLocalIso || getLocalIsoNowPlusHours(workspace.timezone, 2)
  );

  const initTargets = (): PlatformId[] => {
    if (editingPost && editingPost.targets.length > 0) {
      return Array.from(new Set(editingPost.targets.map((t) => t.platform)));
    }
    if (initialTemplate && initialTemplate.targetPlatforms.length > 0) {
      return initialTemplate.targetPlatforms;
    }
    const connected = Array.from(new Set(accounts.map((a) => a.platform)));
    return connected.length > 0 ? connected : DEFAULT_SELECTED.slice(0, 2);
  };

  const [selectedPlatforms, setSelectedPlatforms] = useState<PlatformId[]>(initTargets);
  const [activeTab, setActiveTab] = useState<PlatformId | 'base'>('base');
  const [perPlatform, setPerPlatform] = useState<Record<string, PerPlatformState>>(() => {
    const map: Record<string, PerPlatformState> = {};
    for (const p of platforms) {
      const existingTgt = editingPost?.targets.find((t) => t.platform === p.id);
      const defaultAcc = accounts.find((a) => a.platform === p.id);
      map[p.id] = {
        accountId: existingTgt?.accountId ?? defaultAcc?.id ?? null,
        captionOverride: existingTgt?.captionOverride || '',
        titleOverride: existingTgt?.titleOverride || '',
        linkOverride: existingTgt?.linkOverride || '',
        options: existingTgt?.platformOptions || (p.id === 'reddit' ? { postType: 'self' } : p.id === 'youtube' ? { privacyStatus: 'public', categoryId: '22', isShort: false } : {}),
      };
    }
    return map;
  });

  // Recurrence option
  const [isRecurring, setIsRecurring] = useState(false);
  const [recFreq, setRecFreq] = useState<'daily' | 'weekly' | 'monthly'>('weekly');
  const [recWeekdays, setRecWeekdays] = useState<number[]>([2, 4]);
  const [recEndsOn, setRecEndsOn] = useState('');
  const [recName, setRecName] = useState('');

  // Dynamic lookups (Reddit flairs, Pinterest boards, TikTok creator info)
  const [redditFlairs, setRedditFlairs] = useState<Array<{ id: string; text: string }>>([]);
  const [pinterestBoards, setPinterestBoards] = useState<Array<{ id: string; name: string }>>([]);
  const [tiktokCreator, setTiktokCreator] = useState<{
    creatorUsername?: string;
    privacyLevelOptions: string[];
    commentDisabled: boolean;
    duetDisabled: boolean;
    stitchDisabled: boolean;
  } | null>(null);

  const [showMediaPicker, setShowMediaPicker] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const previewPlatform: PlatformId = activeTab === 'base' ? selectedPlatforms[0] || 'bluesky' : activeTab;

  // Fetch Pinterest boards when Pinterest tab active & connected
  useEffect(() => {
    if (activeTab !== 'pinterest') return;
    const accId = perPlatform.pinterest?.accountId;
    if (!accId) return;
    api
      .get<{ boards: Array<{ id: string; name: string }> }>(`/api/accounts/${accId}/pinterest-boards`)
      .then((r) => setPinterestBoards(r.boards))
      .catch(() => setPinterestBoards([]));
  }, [activeTab, perPlatform.pinterest?.accountId]);

  // Fetch TikTok creator_info (mandatory for TikTok UX audit compliance!)
  useEffect(() => {
    if (activeTab !== 'tiktok') return;
    const accId = perPlatform.tiktok?.accountId;
    if (!accId) return;
    api
      .get<{
        creatorInfo: {
          creatorUsername?: string;
          privacyLevelOptions: string[];
          commentDisabled: boolean;
          duetDisabled: boolean;
          stitchDisabled: boolean;
        };
      }>(`/api/accounts/${accId}/tiktok-creator-info`)
      .then((r) => setTiktokCreator(r.creatorInfo))
      .catch(() => setTiktokCreator(null));
  }, [activeTab, perPlatform.tiktok?.accountId]);

  const loadRedditFlairs = async () => {
    const accId = perPlatform.reddit?.accountId;
    const sub = String(perPlatform.reddit?.options.subreddit || '').trim();
    if (!accId || !sub) return;
    try {
      const r = await api.get<{ flairs: Array<{ id: string; text: string }> }>(
        `/api/accounts/${accId}/reddit-flairs?subreddit=${encodeURIComponent(sub)}`
      );
      setRedditFlairs(r.flairs);
    } catch {
      setRedditFlairs([]);
    }
  };

  const togglePlatform = (id: PlatformId) => {
    setSelectedPlatforms((prev) => {
      if (prev.includes(id)) {
        const next = prev.filter((x) => x !== id);
        if (activeTab === id) setActiveTab('base');
        return next;
      }
      return [...prev, id];
    });
  };

  const updatePlat = (id: PlatformId, patch: Partial<PerPlatformState>) => {
    setPerPlatform((prev) => ({
      ...prev,
      [id]: { ...prev[id], ...patch },
    }));
  };

  const updatePlatOption = (id: PlatformId, key: string, value: unknown) => {
    setPerPlatform((prev) => ({
      ...prev,
      [id]: { ...prev[id], options: { ...prev[id].options, [key]: value } },
    }));
  };

  const hashtags = hashtagsRaw
    .split(/[\s,]+/)
    .map((h) => h.trim())
    .filter(Boolean);

  const attachedMedia = mediaIds
    .map((id) => media.find((m) => m.id === id))
    .filter((m): m is MediaAsset => Boolean(m));

  const buildTargetsPayload = () =>
    selectedPlatforms.map((pid) => {
      const st = perPlatform[pid];
      return {
        platform: pid,
        accountId: st?.accountId || null,
        accountType: accounts.find((a) => a.id === st?.accountId)?.accountType || 'default',
        captionOverride: st?.captionOverride.trim() ? st.captionOverride : null,
        titleOverride: st?.titleOverride.trim() ? st.titleOverride : null,
        linkOverride: st?.linkOverride.trim() ? st.linkOverride : null,
        platformOptions: st?.options || {},
      };
    });

  const handleSave = async (mode: 'draft' | 'schedule' | 'publish_now') => {
    setSaving(true);
    setError('');
    try {
      const targets = buildTargetsPayload();
      if (isRecurring && !editingPost && mode === 'schedule') {
        const timePart = scheduledLocalIso.slice(11, 16) || '09:00';
        const startsOn = scheduledLocalIso.slice(0, 10);
        const r = await api.post<{ generatedPosts: number }>('/api/recurrences', {
          workspaceId: workspace.id,
          name: recName.trim() || title.trim() || 'Recurring Series',
          frequency: recFreq,
          intervalVal: 1,
          weekdays: recWeekdays,
          dayOfMonth: Number.parseInt(startsOn.slice(8, 10), 10) || 1,
          timeOfDay: timePart,
          timezone,
          startsOn,
          endsOn: recEndsOn || null,
          templatePayload: {
            title,
            baseContent,
            baseLink,
            hashtags,
            mediaIds,
            targets,
          },
        });
        onSaved(`Recurring series created (${r.generatedPosts} upcoming posts scheduled).`);
        onClose();
        return;
      }

      const payload = {
        workspaceId: workspace.id,
        title,
        baseContent,
        baseLink,
        hashtags,
        mediaIds,
        mode,
        scheduledLocalIso,
        scheduledTimezone: timezone,
        targets,
      };
      if (editingPost) {
        const res = await api.patch<{ dstNote?: string }>(`/api/posts/${editingPost.id}`, payload);
        onSaved(res.dstNote || (mode === 'draft' ? 'Draft updated.' : 'Post updated.'));
      } else {
        const res = await api.post<{ dstNote?: string }>('/api/posts', payload);
        onSaved(
          res.dstNote ||
            (mode === 'draft' ? 'Draft saved.' : mode === 'publish_now' ? 'Queued for immediate publishing.' : 'Post scheduled.')
        );
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save post.');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveTemplate = async () => {
    const name = window.prompt('Template name:', title || 'Weekly Update Template');
    if (!name?.trim()) return;
    try {
      await api.post('/api/templates', {
        workspaceId: workspace.id,
        name: name.trim(),
        baseTitle: title,
        baseContent,
        baseLink,
        hashtags,
        mediaIds,
        targetPlatforms: selectedPlatforms,
      });
      onSaved(`Saved template "${name.trim()}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save template.');
    }
  };

  const applyTemplate = (tplId: string) => {
    const tpl = templates.find((t) => t.id === tplId);
    if (!tpl) return;
    setTitle(tpl.baseTitle);
    setBaseContent(tpl.baseContent);
    setBaseLink(tpl.baseLink);
    setHashtagsRaw(tpl.hashtags.join(' '));
    setMediaIds(tpl.mediaIds);
    if (tpl.targetPlatforms.length) setSelectedPlatforms(tpl.targetPlatforms);
  };

  const handleDelete = async () => {
    if (!editingPost || !window.confirm('Delete this post permanently?')) return;
    setSaving(true);
    try {
      await api.del(`/api/posts/${editingPost.id}`);
      onSaved('Post deleted.');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete post.');
    } finally {
      setSaving(false);
    }
  };

  const activePlatInfo = activeTab === 'base' ? null : platforms.find((p) => p.id === activeTab);
  const activePlatState = activeTab === 'base' ? null : perPlatform[activeTab];
  const xCost = estimateXCostDollars(perPlatform.x?.captionOverride || baseContent, perPlatform.x?.linkOverride || baseLink);
  const prevState = perPlatform[previewPlatform];
  const prevAcc = accounts.find((a) => a.id === prevState?.accountId);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div className="row">
            <h3 className="card-title">{editingPost ? 'Edit Post' : 'Create Post'}</h3>
            <span className="pill pill-slate">
              <span className="ws-dot" style={{ background: workspace.accentColor, width: 7, height: 7 }} />
              {workspace.name}
            </span>
          </div>
          <div className="row">
            {templates.length > 0 && !editingPost && (
              <select
                className="select"
                style={{ width: 170, padding: '4px 8px', fontSize: 12 }}
                defaultValue=""
                onChange={(e) => {
                  applyTemplate(e.target.value);
                  e.target.value = '';
                }}
              >
                <option value="">Apply template…</option>
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>{t.name}</option>
                ))}
              </select>
            )}
            <button className="btn btn-sm btn-ghost" onClick={handleSaveTemplate} title="Save as reusable template">
              <BookmarkPlus size={14} /> Template
            </button>
            <button className="icon-btn" onClick={onClose} aria-label="Close composer">
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="modal-body">
          {error && (
            <div className="alert alert-red">
              <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: 1 }} />
              <span>{error}</span>
            </div>
          )}

          {/* Target platform toggles */}
          <div className="field">
            <label>Publish to platforms</label>
            <div className="platform-picker">
              {platforms.map((p) => {
                const sel = selectedPlatforms.includes(p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    className={`plat-toggle ${sel ? 'selected' : ''}`}
                    onClick={() => togglePlatform(p.id)}
                  >
                    <PlatformBadge platform={p.id} size="xs" />
                    <span>{p.name.replace(' / Twitter', '').replace(' Pages', '').replace(' & Shorts', '')}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="composer-split">
            {/* LEFT: Editing Tabs */}
            <div>
              <div className="tabs">
                <button className={`tab-btn ${activeTab === 'base' ? 'active' : ''}`} onClick={() => setActiveTab('base')}>
                  Base Content
                </button>
                {selectedPlatforms.map((pid) => (
                  <button
                    key={pid}
                    className={`tab-btn ${activeTab === pid ? 'active' : ''}`}
                    onClick={() => setActiveTab(pid)}
                  >
                    {PLATFORM_META[pid].name.replace(' / Twitter', '')}
                  </button>
                ))}
              </div>

              {activeTab === 'base' ? (
                <>
                  <div className="field">
                    <label>Title (used by YouTube, Reddit, Pinterest & internal calendar label)</label>
                    <input
                      className="input"
                      placeholder="Short descriptive title…"
                      value={title}
                      onChange={(e) => setTitle(e.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label>Caption / Body</label>
                    <textarea
                      className="textarea"
                      style={{ minHeight: 140 }}
                      placeholder="Write your post copy once, then customize per platform tab if needed…"
                      value={baseContent}
                      onChange={(e) => setBaseContent(e.target.value)}
                    />
                    <div className="row" style={{ marginTop: 4 }}>
                      {selectedPlatforms.map((pid) => {
                        const info = platforms.find((p) => p.id === pid);
                        if (!info) return null;
                        const count = effectiveCharCount(pid, perPlatform[pid]?.captionOverride || baseContent, perPlatform[pid]?.linkOverride || baseLink);
                        const over = count > info.maxTextLength;
                        return (
                          <span key={pid} className={`pill ${over ? 'pill-red' : 'pill-slate'}`}>
                            {PLATFORM_META[pid].short}: {count}/{info.maxTextLength}
                          </span>
                        );
                      })}
                    </div>
                  </div>
                  <div className="two-col" style={{ gap: 12 }}>
                    <div className="field">
                      <label>Hashtags (space or comma separated)</label>
                      <input
                        className="input"
                        placeholder="#Ethics #CivicAction"
                        value={hashtagsRaw}
                        onChange={(e) => setHashtagsRaw(e.target.value)}
                      />
                    </div>
                    <div className="field">
                      <label>Link URL (optional)</label>
                      <input
                        className="input"
                        placeholder="https://themoralcoalition.org/..."
                        value={baseLink}
                        onChange={(e) => setBaseLink(e.target.value)}
                      />
                    </div>
                  </div>
                  <div className="field">
                    <label>Media Attachments ({attachedMedia.length})</label>
                    <div className="row">
                      <button type="button" className="btn btn-sm" onClick={() => setShowMediaPicker(true)}>
                        <ImageIcon size={14} /> Choose / Upload Media
                      </button>
                      {attachedMedia.map((m) => (
                        <span key={m.id} className="pill pill-slate">
                          {m.filename.slice(0, 22)}
                          <button
                            type="button"
                            className="icon-btn"
                            style={{ width: 16, height: 16 }}
                            onClick={() => setMediaIds((prev) => prev.filter((id) => id !== m.id))}
                          >
                            <X size={11} />
                          </button>
                        </span>
                      ))}
                    </div>
                  </div>

                  {/* Warnings for special platforms */}
                  {selectedPlatforms.includes('x') && (
                    <div className="alert alert-amber">
                      <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: 1 }} />
                      <div>
                        <strong>X API Pay-Per-Use Estimate: ${xCost.dollars}</strong>
                        {xCost.hasUrl && ' (URL surcharge: ~13× higher than plain text!)'}.
                        Workspace cap: <strong>${(workspace.xMonthlyBudgetCents / 100).toFixed(2)}/mo</strong>.
                      </div>
                    </div>
                  )}
                  {selectedPlatforms.includes('reddit') && !perPlatform.reddit?.accountId && (
                    <div className="alert alert-blue">
                      <div>
                        <strong>Reddit Manual Handoff Mode:</strong> New public Reddit Data API requests closed Oct 31, 2026.
                        This post will appear on your calendar and notify you with a one-click <code>reddit.com/submit</code> copy helper.
                      </div>
                    </div>
                  )}
                </>
              ) : activePlatInfo && activePlatState ? (
                <>
                  <div className="field">
                    <label>Connected {activePlatInfo.name} Account</label>
                    <select
                      className="select"
                      value={activePlatState.accountId || ''}
                      onChange={(e) => updatePlat(activeTab, { accountId: e.target.value || null })}
                    >
                      <option value="">
                        {activeTab === 'reddit' ? 'Manual Handoff (no API key connected)' : '— Select account —'}
                      </option>
                      {accounts
                        .filter((a) => a.platform === activeTab)
                        .map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.displayName} ({a.accountType}) — {a.status}
                          </option>
                        ))}
                    </select>
                  </div>

                  {activePlatInfo.supportsTitle && (
                    <div className="field">
                      <label>{activePlatInfo.name} Title Override (leave blank to use base title)</label>
                      <input
                        className="input"
                        value={activePlatState.titleOverride}
                        placeholder={title || 'Platform-specific title…'}
                        onChange={(e) => updatePlat(activeTab, { titleOverride: e.target.value })}
                      />
                    </div>
                  )}

                  <div className="field">
                    <label>{activePlatInfo.name} Caption Override (leave blank to inherit base copy)</label>
                    <textarea
                      className="textarea"
                      value={activePlatState.captionOverride}
                      placeholder={baseContent || 'Platform-specific caption…'}
                      onChange={(e) => updatePlat(activeTab, { captionOverride: e.target.value })}
                    />
                  </div>

                  {/* Platform-Specific Controls */}
                  {activeTab === 'reddit' && (
                    <div className="card" style={{ background: 'var(--surface-subtle)', padding: 14 }}>
                      <div className="card-title mb-3" style={{ fontSize: 13 }}>Reddit Settings</div>
                      <div className="two-col" style={{ gap: 10 }}>
                        <div className="field">
                          <label>Subreddit (without r/)</label>
                          <div className="row" style={{ flexWrap: 'nowrap' }}>
                            <input
                              className="input"
                              placeholder="e.g. ethics"
                              value={String(activePlatState.options.subreddit || '')}
                              onChange={(e) => updatePlatOption('reddit', 'subreddit', e.target.value)}
                            />
                            {activePlatState.accountId && (
                              <button type="button" className="btn btn-sm" onClick={() => void loadRedditFlairs()}>
                                Load Flairs
                              </button>
                            )}
                          </div>
                        </div>
                        <div className="field">
                          <label>Post Type</label>
                          <select
                            className="select"
                            value={String(activePlatState.options.postType || 'self')}
                            onChange={(e) => updatePlatOption('reddit', 'postType', e.target.value)}
                          >
                            <option value="self">Text / Self Post</option>
                            <option value="link">Link Post</option>
                            <option value="image">Image Post</option>
                            <option value="video">Video Post</option>
                          </select>
                        </div>
                      </div>
                      <div className="two-col" style={{ gap: 10 }}>
                        <div className="field">
                          <label>Flair</label>
                          {redditFlairs.length > 0 ? (
                            <select
                              className="select"
                              value={String(activePlatState.options.flairId || '')}
                              onChange={(e) => {
                                const f = redditFlairs.find((x) => x.id === e.target.value);
                                updatePlatOption('reddit', 'flairId', e.target.value);
                                updatePlatOption('reddit', 'flairText', f?.text || '');
                              }}
                            >
                              <option value="">No flair</option>
                              {redditFlairs.map((f) => (
                                <option key={f.id} value={f.id}>{f.text}</option>
                              ))}
                            </select>
                          ) : (
                            <input
                              className="input"
                              placeholder="Flair text (optional)"
                              value={String(activePlatState.options.flairText || '')}
                              onChange={(e) => updatePlatOption('reddit', 'flairText', e.target.value)}
                            />
                          )}
                        </div>
                        <div className="row" style={{ alignSelf: 'center', marginTop: 8 }}>
                          <label className="row" style={{ fontSize: 12.5 }}>
                            <input
                              type="checkbox"
                              checked={Boolean(activePlatState.options.nsfw)}
                              onChange={(e) => updatePlatOption('reddit', 'nsfw', e.target.checked)}
                            />
                            NSFW
                          </label>
                          <label className="row" style={{ fontSize: 12.5 }}>
                            <input
                              type="checkbox"
                              checked={Boolean(activePlatState.options.spoiler)}
                              onChange={(e) => updatePlatOption('reddit', 'spoiler', e.target.checked)}
                            />
                            Spoiler
                          </label>
                        </div>
                      </div>
                    </div>
                  )}

                  {activeTab === 'youtube' && (
                    <div className="card" style={{ background: 'var(--surface-subtle)', padding: 14 }}>
                      <div className="two-col" style={{ gap: 10 }}>
                        <div className="field">
                          <label>Visibility</label>
                          <select
                            className="select"
                            value={String(activePlatState.options.privacyStatus || 'public')}
                            onChange={(e) => updatePlatOption('youtube', 'privacyStatus', e.target.value)}
                          >
                            <option value="public">Public</option>
                            <option value="unlisted">Unlisted</option>
                            <option value="private">Private</option>
                          </select>
                        </div>
                        <div className="field">
                          <label>Category ID</label>
                          <select
                            className="select"
                            value={String(activePlatState.options.categoryId || '22')}
                            onChange={(e) => updatePlatOption('youtube', 'categoryId', e.target.value)}
                          >
                            <option value="22">People & Blogs (22)</option>
                            <option value="25">News & Politics (25)</option>
                            <option value="27">Education (27)</option>
                            <option value="29">Nonprofits & Activism (29)</option>
                          </select>
                        </div>
                      </div>
                      <label className="row" style={{ fontSize: 12.5 }}>
                        <input
                          type="checkbox"
                          checked={Boolean(activePlatState.options.isShort)}
                          onChange={(e) => updatePlatOption('youtube', 'isShort', e.target.checked)}
                        />
                        Publish as YouTube Short (use vertical 9:16 video ≤60s; appends #Shorts)
                      </label>
                    </div>
                  )}

                  {activeTab === 'tiktok' && (
                    <div className="card" style={{ background: 'var(--surface-subtle)', padding: 14 }}>
                      <div className="field-hint mb-3">
                        TikTok Audit Compliance: You must explicitly select a privacy level (no default is pre-selected).
                        {tiktokCreator?.creatorUsername && ` Creator: @${tiktokCreator.creatorUsername}.`}
                        {!activePlatInfo.tiktokAudited && ' App is currently unaudited — only SELF_ONLY (private) works until approved.'}
                      </div>
                      <div className="field">
                        <label>Privacy Level (required)</label>
                        <select
                          className="select"
                          value={String(activePlatState.options.privacyLevel || '')}
                          onChange={(e) => updatePlatOption('tiktok', 'privacyLevel', e.target.value)}
                        >
                          <option value="">— Select privacy level —</option>
                          {(tiktokCreator?.privacyLevelOptions || ['SELF_ONLY', 'MUTUAL_FOLLOW_FRIENDS', 'PUBLIC_TO_EVERYONE']).map(
                            (opt) => (
                              <option key={opt} value={opt}>{opt}</option>
                            )
                          )}
                        </select>
                      </div>
                      <div className="row" style={{ gap: 14, marginBottom: 10, fontSize: 12.5 }}>
                        <label className="row">
                          <input
                            type="checkbox"
                            checked={Boolean(activePlatState.options.disableComment)}
                            disabled={tiktokCreator?.commentDisabled}
                            onChange={(e) => updatePlatOption('tiktok', 'disableComment', e.target.checked)}
                          />
                          Disable comments
                        </label>
                        <label className="row">
                          <input
                            type="checkbox"
                            checked={Boolean(activePlatState.options.brandOrganic)}
                            onChange={(e) => updatePlatOption('tiktok', 'brandOrganic', e.target.checked)}
                          />
                          Own brand promotion
                        </label>
                        <label className="row">
                          <input
                            type="checkbox"
                            checked={Boolean(activePlatState.options.brandContent)}
                            onChange={(e) => updatePlatOption('tiktok', 'brandContent', e.target.checked)}
                          />
                          Paid partnership
                        </label>
                      </div>
                      <label className="row" style={{ fontSize: 12 }}>
                        <input
                          type="checkbox"
                          checked={Boolean(activePlatState.options.confirmedDisclosure)}
                          onChange={(e) => updatePlatOption('tiktok', 'confirmedDisclosure', e.target.checked)}
                        />
                        I confirm this content complies with TikTok Music & Branded Content terms.
                      </label>
                    </div>
                  )}

                  {activeTab === 'pinterest' && (
                    <div className="card" style={{ background: 'var(--surface-subtle)', padding: 14 }}>
                      <div className="field">
                        <label>Pinterest Board</label>
                        {pinterestBoards.length > 0 ? (
                          <select
                            className="select"
                            value={String(activePlatState.options.boardId || '')}
                            onChange={(e) => {
                              const b = pinterestBoards.find((x) => x.id === e.target.value);
                              updatePlatOption('pinterest', 'boardId', e.target.value);
                              updatePlatOption('pinterest', 'boardName', b?.name || '');
                            }}
                          >
                            <option value="">— Select board —</option>
                            {pinterestBoards.map((b) => (
                              <option key={b.id} value={b.id}>{b.name}</option>
                            ))}
                          </select>
                        ) : (
                          <input
                            className="input"
                            placeholder="Board ID"
                            value={String(activePlatState.options.boardId || '')}
                            onChange={(e) => updatePlatOption('pinterest', 'boardId', e.target.value)}
                          />
                        )}
                      </div>
                    </div>
                  )}

                  {activeTab === 'threads' && (
                    <div className="field">
                      <label>Reply Control</label>
                      <select
                        className="select"
                        value={String(activePlatState.options.replyControl || 'everyone')}
                        onChange={(e) => updatePlatOption('threads', 'replyControl', e.target.value)}
                      >
                        <option value="everyone">Everyone</option>
                        <option value="accounts_you_follow">Accounts you follow</option>
                        <option value="mentioned_only">Mentioned only</option>
                      </select>
                    </div>
                  )}

                  {activeTab === 'linkedin' && (
                    <div className="field">
                      <label>Visibility</label>
                      <select
                        className="select"
                        value={String(activePlatState.options.visibility || 'PUBLIC')}
                        onChange={(e) => updatePlatOption('linkedin', 'visibility', e.target.value)}
                      >
                        <option value="PUBLIC">Public</option>
                        <option value="CONNECTIONS">Connections only</option>
                      </select>
                    </div>
                  )}
                </>
              ) : null}

              {/* Scheduling & Recurrence */}
              <div className="card mt-3" style={{ background: 'var(--surface-subtle)', padding: 14 }}>
                <div className="row-between mb-3">
                  <div className="row" style={{ fontWeight: 700, fontSize: 13 }}>
                    <Calendar size={14} /> Schedule (DST-Safe)
                  </div>
                  {!editingPost && (
                    <label className="row" style={{ fontSize: 12.5, cursor: 'pointer' }}>
                      <input type="checkbox" checked={isRecurring} onChange={(e) => setIsRecurring(e.target.checked)} />
                      <Repeat size={13} /> Recurring
                    </label>
                  )}
                </div>
                <div className="two-col" style={{ gap: 10 }}>
                  <div className="field" style={{ marginBottom: 0 }}>
                    <label>Date & Local Time</label>
                    <input
                      type="datetime-local"
                      className="input"
                      value={scheduledLocalIso}
                      onChange={(e) => setScheduledLocalIso(e.target.value)}
                    />
                  </div>
                  <div className="field" style={{ marginBottom: 0 }}>
                    <label>Timezone (IANA)</label>
                    <select className="select" value={timezone} onChange={(e) => setTimezone(e.target.value)}>
                      {COMMON_TIMEZONES.map((tz) => (
                        <option key={tz} value={tz}>{tz}</option>
                      ))}
                    </select>
                  </div>
                </div>
                {isRecurring && !editingPost && (
                  <div className="mt-3">
                    <div className="two-col" style={{ gap: 10 }}>
                      <div className="field">
                        <label>Series Name</label>
                        <input
                          className="input"
                          placeholder="Weekly Civic Highlight"
                          value={recName}
                          onChange={(e) => setRecName(e.target.value)}
                        />
                      </div>
                      <div className="field">
                        <label>Frequency</label>
                        <select className="select" value={recFreq} onChange={(e) => setRecFreq(e.target.value as 'daily' | 'weekly' | 'monthly')}>
                          <option value="daily">Daily</option>
                          <option value="weekly">Weekly</option>
                          <option value="monthly">Monthly</option>
                        </select>
                      </div>
                    </div>
                    {recFreq === 'weekly' && (
                      <div className="row mb-3">
                        {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d, idx) => (
                          <button
                            key={d}
                            type="button"
                            className={`btn btn-sm ${recWeekdays.includes(idx) ? 'btn-primary' : ''}`}
                            onClick={() =>
                              setRecWeekdays((prev) =>
                                prev.includes(idx) ? prev.filter((x) => x !== idx) : [...prev, idx].sort()
                              )
                            }
                          >
                            {d}
                          </button>
                        ))}
                      </div>
                    )}
                    <div className="field" style={{ marginBottom: 0 }}>
                      <label>End Date (optional — leave blank to repeat continuously)</label>
                      <input type="date" className="input" value={recEndsOn} onChange={(e) => setRecEndsOn(e.target.value)} />
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* RIGHT: Live Preview */}
            <div>
              <div className="row-between mb-3">
                <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)' }}>LIVE PREVIEW</span>
                <select
                  className="select"
                  style={{ width: 145, padding: '4px 8px', fontSize: 12 }}
                  value={previewPlatform}
                  onChange={(e) => setActiveTab(e.target.value as PlatformId)}
                >
                  {(selectedPlatforms.length ? selectedPlatforms : (['bluesky'] as PlatformId[])).map((pid) => (
                    <option key={pid} value={pid}>{PLATFORM_META[pid].name}</option>
                  ))}
                </select>
              </div>
              <PostPreviewCard
                platform={previewPlatform}
                accountName={prevAcc?.displayName || workspace.name}
                accountHandle={prevAcc?.handle || ''}
                title={prevState?.titleOverride || title}
                caption={prevState?.captionOverride || baseContent}
                hashtags={hashtags}
                link={prevState?.linkOverride || baseLink}
                media={attachedMedia}
                options={prevState?.options || {}}
              />
            </div>
          </div>
        </div>

        <div className="modal-foot">
          <div>
            {editingPost && (
              <button className="btn btn-danger btn-sm" disabled={saving} onClick={() => void handleDelete()}>
                <Trash2 size={13} /> Delete
              </button>
            )}
          </div>
          <div className="row">
            <button className="btn" disabled={saving} onClick={() => void handleSave('draft')}>
              Save Draft
            </button>
            {!isRecurring && (
              <button className="btn" disabled={saving} onClick={() => void handleSave('publish_now')}>
                <Send size={13} /> Publish Now
              </button>
            )}
            <button className="btn btn-primary" disabled={saving} onClick={() => void handleSave('schedule')}>
              <Calendar size={13} /> {saving ? 'Saving…' : isRecurring ? 'Create Series' : editingPost ? 'Update Schedule' : 'Schedule Post'}
            </button>
          </div>
        </div>
      </div>

      {showMediaPicker && (
        <MediaPickerModal
          workspaceId={workspace.id}
          media={media}
          selectedIds={mediaIds}
          onUploaded={onMediaAdded}
          onConfirm={(ids) => {
            setMediaIds(ids);
            setShowMediaPicker(false);
          }}
          onClose={() => setShowMediaPicker(false)}
        />
      )}
    </div>
  );
}
