import { useState, useEffect, useCallback } from 'react';
import {
  Calendar,
  FileText,
  Image,
  BarChart3,
  Link2,
  Settings,
  Plus,
  Bell,
  LogOut,
  Menu,
  X,
  AlertTriangle,
} from 'lucide-react';
import { api } from './api';
import type {
  AuthUser,
  MediaAsset,
  NotificationItem,
  PageRoute,
  PlatformInfo,
  PostRecord,
  PostTemplate,
  RecurrenceRule,
  SocialAccount,
  Workspace,
} from './types';
import { tzAbbreviation } from './utils/time';
import { AuthPage } from './pages/AuthPage';
import { PostsPage } from './pages/PostsPage';
import { MediaPage } from './pages/MediaPage';
import { AnalyticsPage } from './pages/AnalyticsPage';
import { AccountsPage } from './pages/AccountsPage';
import { SettingsPage } from './pages/SettingsPage';
import { CalendarView } from './components/CalendarView';
import { ComposerModal } from './components/ComposerModal';
import { ToastContainer, type ToastItem } from './components/Toast';

interface OverviewCounts {
  scheduled: number;
  drafts: number;
  published: number;
  failed: number;
  connectedAccounts: number;
  mediaCount: number;
  mediaBytes: number;
}

const NAV_ITEMS: Array<{ id: PageRoute; label: string; icon: typeof Calendar }> = [
  { id: 'calendar', label: 'Calendar', icon: Calendar },
  { id: 'posts', label: 'Posts', icon: FileText },
  { id: 'media', label: 'Media', icon: Image },
  { id: 'analytics', label: 'Insights', icon: BarChart3 },
  { id: 'accounts', label: 'Channels', icon: Link2 },
  { id: 'settings', label: 'Settings', icon: Settings },
];

function parseHashRoute(): PageRoute {
  const clean = window.location.hash.replace(/^#\/?/, '').split('?')[0];
  const valid = NAV_ITEMS.map((n) => n.id);
  return valid.includes(clean as PageRoute) ? (clean as PageRoute) : 'calendar';
}

export function App() {
  const [authLoaded, setAuthLoaded] = useState(false);
  const [appName, setAppName] = useState('TMC Social');
  const [initialized, setInitialized] = useState(true);
  const [authDisabled, setAuthDisabled] = useState(false);
  const [user, setUser] = useState<AuthUser | null>(null);

  const [route, setRoute] = useState<PageRoute>(parseHashRoute);
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [platforms, setPlatforms] = useState<PlatformInfo[]>([]);
  const [accounts, setAccounts] = useState<SocialAccount[]>([]);
  const [posts, setPosts] = useState<PostRecord[]>([]);
  const [media, setMedia] = useState<MediaAsset[]>([]);
  const [templates, setTemplates] = useState<PostTemplate[]>([]);
  const [recurrences, setRecurrences] = useState<RecurrenceRule[]>([]);
  const [counts, setCounts] = useState<OverviewCounts | null>(null);
  const [expiringAccounts, setExpiringAccounts] = useState<Array<{ id: string; display_name: string; status: string }>>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notifOpen, setNotifOpen] = useState(false);
  const [calFilter, setCalFilter] = useState('all');

  const [composerOpen, setComposerOpen] = useState(false);
  const [editingPost, setEditingPost] = useState<PostRecord | null>(null);
  const [composerDate, setComposerDate] = useState<string | undefined>();
  const [composerTemplate, setComposerTemplate] = useState<PostTemplate | null>(null);

  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const pushToast = useCallback((message: string, kind: ToastItem['kind'] = 'info') => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev.slice(-3), { id, kind, message }]);
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 4800);
  }, []);

  const navigate = (r: PageRoute) => {
    window.location.hash = `#/${r}`;
    setRoute(r);
    setSidebarOpen(false);
    setNotifOpen(false);
  };

  useEffect(() => {
    const onHash = () => setRoute(parseHashRoute());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    const qs = window.location.hash.split('?')[1];
    if (!qs) return;
    const p = new URLSearchParams(qs);
    if (p.get('oauthSuccess')) {
      pushToast(p.get('oauthSuccess')!, 'success');
      window.location.hash = `#/${parseHashRoute()}`;
    } else if (p.get('oauthError')) {
      pushToast(p.get('oauthError')!, 'error');
      window.location.hash = `#/${parseHashRoute()}`;
    }
  }, [pushToast]);

  useEffect(() => {
    api
      .get<{ appName: string; initialized: boolean; authenticated: boolean; authDisabled?: boolean; user: AuthUser | null }>('/api/auth/status')
      .then((res) => {
        setAppName(res.appName);
        setInitialized(res.initialized);
        setAuthDisabled(Boolean(res.authDisabled));
        setUser(res.authenticated ? res.user : null);
      })
      .finally(() => setAuthLoaded(true));
  }, []);

  const loadWorkspaceMeta = useCallback(async () => {
    if (!user) return;
    const [wsRes, platRes] = await Promise.all([
      api.get<{ workspaces: Workspace[] }>('/api/workspaces'),
      api.get<{ platforms: PlatformInfo[] }>('/api/platforms'),
    ]);
    setWorkspace(wsRes.workspaces[0] || null);
    setPlatforms(platRes.platforms);
  }, [user]);

  useEffect(() => {
    if (user) void loadWorkspaceMeta();
  }, [user, loadWorkspaceMeta]);

  const refreshData = useCallback(async () => {
    if (!user || !workspace) return;
    const q = `workspaceId=${encodeURIComponent(workspace.id)}`;
    const [accR, postR, medR, tplR, recR, ovR, ntfR] = await Promise.all([
      api.get<{ accounts: SocialAccount[] }>(`/api/accounts?${q}`),
      api.get<{ posts: PostRecord[] }>(`/api/posts?${q}`),
      api.get<{ media: MediaAsset[] }>(`/api/media?${q}`),
      api.get<{ templates: PostTemplate[] }>(`/api/templates?${q}`),
      api.get<{ recurrences: RecurrenceRule[] }>(`/api/recurrences?${q}`),
      api.get<{ counts: OverviewCounts; expiringAccounts: Array<{ id: string; display_name: string; status: string }> }>(`/api/overview?${q}`),
      api.get<{ notifications: NotificationItem[]; unreadCount: number }>(`/api/notifications?${q}`),
    ]);
    setAccounts(accR.accounts);
    setPosts(postR.posts);
    setMedia(medR.media);
    setTemplates(tplR.templates);
    setRecurrences(recR.recurrences);
    setCounts(ovR.counts);
    setExpiringAccounts(ovR.expiringAccounts);
    setNotifications(ntfR.notifications);
    setUnreadCount(ntfR.unreadCount);
  }, [user, workspace]);

  useEffect(() => {
    void refreshData();
  }, [refreshData]);

  const openComposer = (opts?: { post?: PostRecord | null; localIso?: string; template?: PostTemplate | null }) => {
    setEditingPost(opts?.post ?? null);
    setComposerDate(opts?.localIso);
    setComposerTemplate(opts?.template ?? null);
    setComposerOpen(true);
  };

  const handleReschedule = async (postId: string, newLocalIso: string) => {
    if (!workspace) return;
    try {
      const res = await api.post<{ dstNote?: string }>(`/api/posts/${postId}/reschedule`, {
        scheduledLocalIso: newLocalIso,
        scheduledTimezone: workspace.timezone,
      });
      pushToast(res.dstNote || `Moved to ${newLocalIso.replace('T', ' ')}.`, 'success');
      void refreshData();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Reschedule failed.', 'error');
    }
  };

  const handleLogout = async () => {
    await api.post('/api/auth/logout');
    setUser(null);
    setWorkspace(null);
  };

  if (!authLoaded) {
    return <div className="auth-page"><div className="muted">Loading {appName}…</div></div>;
  }

  if (!user) {
    return (
      <AuthPage
        appName={appName}
        initialized={initialized}
        onAuthenticated={(u) => {
          setInitialized(true);
          setUser(u);
        }}
      />
    );
  }

  const pageLabel = NAV_ITEMS.find((n) => n.id === route)?.label ?? 'Calendar';

  return (
    <div className="app-shell">
      <div className={`sidebar-backdrop ${sidebarOpen ? 'open' : ''}`} onClick={() => setSidebarOpen(false)} />
      <aside className={`sidebar ${sidebarOpen ? 'open' : ''}`}>
        <div className="sidebar-brand">
          <img src="/brand/tmc-logo.webp" alt="The Moral Coalition emblem" className="brand-emblem" />
          <div className="brand-wordmark-wrap">
            <img src="/brand/tmc-wordmark.webp" alt="The Moral Coalition" className="brand-wordmark" />
            <span className="brand-sub-pill">Social</span>
          </div>
          <button
            className="icon-btn mobile-menu-btn"
            style={{ marginLeft: 'auto' }}
            onClick={() => setSidebarOpen(false)}
            aria-label="Close menu"
          >
            <X size={18} />
          </button>
        </div>

        <button className="btn btn-primary sidebar-cta" disabled={!workspace} onClick={() => openComposer()}>
          <Plus size={16} /> New Post
        </button>

        <nav className="sidebar-nav" aria-label="Main navigation">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                className={`nav-item ${route === item.id ? 'active' : ''}`}
                onClick={() => navigate(item.id)}
              >
                <Icon size={17} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="sidebar-foot">
          <div className="row-between">
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 500 }}>
              {authDisabled ? 'Local desktop app' : user.displayName}
            </span>
            {!authDisabled && (
              <button className="icon-btn" onClick={() => void handleLogout()} title="Sign out" aria-label="Sign out">
                <LogOut size={15} />
              </button>
            )}
          </div>
        </div>
      </aside>

      <div className="main-col">
        <header className="topbar">
          <div className="topbar-left">
            <button className="icon-btn mobile-menu-btn" onClick={() => setSidebarOpen(true)} aria-label="Open menu">
              <Menu size={19} />
            </button>
            <h1 className="page-title">{pageLabel}</h1>
            {workspace && (
              <span className="tz-chip">
                {workspace.timezone} · {tzAbbreviation(workspace.timezone)}
              </span>
            )}
          </div>
          <div className="topbar-right">
            <div className="popover-wrap">
              <button className="icon-btn" aria-label="Notifications" onClick={() => setNotifOpen((o) => !o)}>
                <Bell size={18} />
                {unreadCount > 0 && <span className="badge-dot">{unreadCount}</span>}
              </button>
              {notifOpen && (
                <div className="popover">
                  <div className="row-between" style={{ padding: '11px 15px', borderBottom: '1px solid var(--border)' }}>
                    <strong>Notifications</strong>
                    {unreadCount > 0 && (
                      <button
                        className="btn btn-sm btn-ghost"
                        onClick={async () => {
                          await api.post('/api/notifications/read-all');
                          void refreshData();
                        }}
                      >
                        Clear all
                      </button>
                    )}
                  </div>
                  {notifications.length === 0 ? (
                    <div className="empty-state" style={{ padding: 24 }}>All caught up.</div>
                  ) : (
                    notifications.map((n) => (
                      <div key={n.id} className={`notif-item ${!n.read_at ? 'unread' : ''}`}>
                        <div style={{ fontWeight: 700, color: n.severity === 'error' ? 'var(--red)' : 'var(--text)' }}>
                          {n.title}
                        </div>
                        <div className="muted" style={{ marginTop: 2 }}>{n.message}</div>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
            <button className="btn btn-primary btn-sm" disabled={!workspace} onClick={() => openComposer()}>
              <Plus size={14} /> Compose
            </button>
          </div>
        </header>

        <main className="content">
          {!workspace ? (
            <div className="muted">Loading…</div>
          ) : (
            <>
              {(counts?.failed ?? 0) > 0 && route !== 'settings' && (
                <div className="alert alert-red">
                  <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: 2 }} />
                  <div style={{ flex: 1 }}>
                    <strong>{counts!.failed} post(s) failed to publish.</strong>
                    <button className="btn btn-sm" style={{ marginLeft: 10 }} onClick={() => navigate('settings')}>
                      View &amp; Retry
                    </button>
                  </div>
                </div>
              )}

              {expiringAccounts.length > 0 && route !== 'accounts' && (
                <div className="alert alert-amber">
                  <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: 2 }} />
                  <div style={{ flex: 1 }}>
                    <strong>{expiringAccounts.length} channel token(s) expiring soon:</strong>{' '}
                    {expiringAccounts.map((a) => a.display_name).join(', ')}.
                    <button className="btn btn-sm" style={{ marginLeft: 10 }} onClick={() => navigate('accounts')}>
                      Reconnect
                    </button>
                  </div>
                </div>
              )}

              {route === 'calendar' ? (
                <>
                  <div className="summary-strip">
                    <button className="summary-tile" onClick={() => navigate('posts')}>
                      <div>
                        <div className="summary-tile-label">Scheduled</div>
                        <div className="summary-tile-val">{counts?.scheduled ?? 0}</div>
                      </div>
                    </button>
                    <button className="summary-tile" onClick={() => navigate('posts')}>
                      <div>
                        <div className="summary-tile-label">Published</div>
                        <div className="summary-tile-val" style={{ color: 'var(--green)' }}>{counts?.published ?? 0}</div>
                      </div>
                    </button>
                    <button className="summary-tile" onClick={() => navigate('posts')}>
                      <div>
                        <div className="summary-tile-label">Drafts</div>
                        <div className="summary-tile-val">{counts?.drafts ?? 0}</div>
                      </div>
                    </button>
                    <button className="summary-tile" onClick={() => navigate('accounts')}>
                      <div>
                        <div className="summary-tile-label">Connected Channels</div>
                        <div className="summary-tile-val" style={{ color: 'var(--accent)' }}>{counts?.connectedAccounts ?? 0}</div>
                      </div>
                    </button>
                  </div>

                  <CalendarView
                    posts={posts}
                    timezone={workspace.timezone}
                    platformFilter={calFilter}
                    availablePlatforms={platforms.map((p) => p.id)}
                    onPlatformFilter={setCalFilter}
                    onSelectPost={(p) => openComposer({ post: p })}
                    onCreateAt={(localIso) => openComposer({ localIso })}
                    onReschedule={(id, iso) => void handleReschedule(id, iso)}
                  />
                </>
              ) : route === 'posts' ? (
                <PostsPage
                  workspace={workspace}
                  posts={posts}
                  templates={templates}
                  recurrences={recurrences}
                  onEditPost={(p) => openComposer({ post: p })}
                  onCompose={() => openComposer()}
                  onUseTemplate={(tpl) => openComposer({ template: tpl })}
                  onChanged={() => void refreshData()}
                  onToast={pushToast}
                />
              ) : route === 'media' ? (
                <MediaPage
                  workspace={workspace}
                  media={media}
                  onChanged={() => void refreshData()}
                  onToast={pushToast}
                />
              ) : route === 'analytics' ? (
                <AnalyticsPage workspace={workspace} onToast={pushToast} />
              ) : route === 'accounts' ? (
                <AccountsPage
                  workspace={workspace}
                  platforms={platforms}
                  accounts={accounts}
                  onChanged={() => void refreshData()}
                  onToast={pushToast}
                />
              ) : (
                <SettingsPage
                  activeWorkspace={workspace}
                  authDisabled={authDisabled}
                  onWorkspacesChanged={() => void loadWorkspaceMeta()}
                  onToast={pushToast}
                />
              )}
            </>
          )}
        </main>
      </div>

      {composerOpen && workspace && (
        <ComposerModal
          workspace={workspace}
          platforms={platforms}
          accounts={accounts}
          media={media}
          templates={templates}
          editingPost={editingPost}
          initialLocalIso={composerDate}
          initialTemplate={composerTemplate}
          onMediaAdded={(assets) => setMedia((prev) => [...assets, ...prev])}
          onSaved={(msg) => {
            pushToast(msg, 'success');
            void refreshData();
          }}
          onClose={() => setComposerOpen(false)}
        />
      )}

      <ToastContainer toasts={toasts} onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))} />
    </div>
  );
}
