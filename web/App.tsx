import { useState, useEffect, useCallback } from 'react';
import {
  LayoutDashboard,
  Calendar,
  FileText,
  Image,
  BarChart3,
  Link2,
  Activity,
  Settings,
  Plus,
  Bell,
  LogOut,
  Menu,
  X,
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
import { OverviewPage, type OverviewData } from './pages/OverviewPage';
import { PostsPage } from './pages/PostsPage';
import { MediaPage } from './pages/MediaPage';
import { AnalyticsPage } from './pages/AnalyticsPage';
import { AccountsPage } from './pages/AccountsPage';
import { ActivityPage } from './pages/ActivityPage';
import { SettingsPage } from './pages/SettingsPage';
import { CalendarView } from './components/CalendarView';
import { ComposerModal } from './components/ComposerModal';
import { ToastContainer, type ToastItem } from './components/Toast';

const NAV_ITEMS: Array<{ id: PageRoute; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'calendar', label: 'Calendar', icon: Calendar },
  { id: 'posts', label: 'Posts & Templates', icon: FileText },
  { id: 'media', label: 'Media Library', icon: Image },
  { id: 'analytics', label: 'Analytics', icon: BarChart3 },
  { id: 'accounts', label: 'Accounts', icon: Link2 },
  { id: 'activity', label: 'Activity & Errors', icon: Activity },
  { id: 'settings', label: 'Settings & Backups', icon: Settings },
];

function parseHashRoute(): PageRoute {
  const clean = window.location.hash.replace(/^#\/?/, '').split('?')[0];
  const valid = NAV_ITEMS.map((n) => n.id);
  return valid.includes(clean as PageRoute) ? (clean as PageRoute) : 'overview';
}

export function App() {
  const [authLoaded, setAuthLoaded] = useState(false);
  const [appName, setAppName] = useState('Meridian Social');
  const [initialized, setInitialized] = useState(true);
  const [user, setUser] = useState<AuthUser | null>(null);

  const [route, setRoute] = useState<PageRoute>(parseHashRoute);
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [activeWsId, setActiveWsId] = useState<string>('');
  const [platforms, setPlatforms] = useState<PlatformInfo[]>([]);
  const [accounts, setAccounts] = useState<SocialAccount[]>([]);
  const [posts, setPosts] = useState<PostRecord[]>([]);
  const [media, setMedia] = useState<MediaAsset[]>([]);
  const [templates, setTemplates] = useState<PostTemplate[]>([]);
  const [recurrences, setRecurrences] = useState<RecurrenceRule[]>([]);
  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notifOpen, setNotifOpen] = useState(false);
  const [calFilter, setCalFilter] = useState('all');

  // Composer state
  const [composerOpen, setComposerOpen] = useState(false);
  const [editingPost, setEditingPost] = useState<PostRecord | null>(null);
  const [composerDate, setComposerDate] = useState<string | undefined>();
  const [composerTemplate, setComposerTemplate] = useState<PostTemplate | null>(null);

  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const pushToast = useCallback((message: string, kind: ToastItem['kind'] = 'info') => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev.slice(-3), { id, kind, message }]);
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 5000);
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

  // Show OAuth callback status notices from URL hash query string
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

  const checkAuth = useCallback(() => {
    api
      .get<{ appName: string; initialized: boolean; authenticated: boolean; user: AuthUser | null }>('/api/auth/status')
      .then((res) => {
        setAppName(res.appName);
        setInitialized(res.initialized);
        setUser(res.authenticated ? res.user : null);
      })
      .finally(() => setAuthLoaded(true));
  }, []);

  useEffect(() => {
    checkAuth();
  }, [checkAuth]);

  const loadWorkspaces = useCallback(async () => {
    if (!user) return;
    const [wsRes, platRes] = await Promise.all([
      api.get<{ workspaces: Workspace[] }>('/api/workspaces'),
      api.get<{ platforms: PlatformInfo[] }>('/api/platforms'),
    ]);
    setWorkspaces(wsRes.workspaces);
    setPlatforms(platRes.platforms);
    setActiveWsId((cur) =>
      cur && wsRes.workspaces.some((w) => w.id === cur) ? cur : wsRes.workspaces[0]?.id || ''
    );
  }, [user]);

  useEffect(() => {
    if (user) void loadWorkspaces();
  }, [user, loadWorkspaces]);

  const refreshWorkspaceData = useCallback(async () => {
    if (!user || !activeWsId) return;
    const q = `workspaceId=${encodeURIComponent(activeWsId)}`;
    const [accR, postR, medR, tplR, recR, ovR, ntfR] = await Promise.all([
      api.get<{ accounts: SocialAccount[] }>(`/api/accounts?${q}`),
      api.get<{ posts: PostRecord[] }>(`/api/posts?${q}`),
      api.get<{ media: MediaAsset[] }>(`/api/media?${q}`),
      api.get<{ templates: PostTemplate[] }>(`/api/templates?${q}`),
      api.get<{ recurrences: RecurrenceRule[] }>(`/api/recurrences?${q}`),
      api.get<OverviewData>(`/api/overview?${q}`),
      api.get<{ notifications: NotificationItem[]; unreadCount: number }>(`/api/notifications?${q}`),
    ]);
    setAccounts(accR.accounts);
    setPosts(postR.posts);
    setMedia(medR.media);
    setTemplates(tplR.templates);
    setRecurrences(recR.recurrences);
    setOverview(ovR);
    setNotifications(ntfR.notifications);
    setUnreadCount(ntfR.unreadCount);
  }, [user, activeWsId]);

  useEffect(() => {
    void refreshWorkspaceData();
  }, [refreshWorkspaceData]);

  const activeWorkspace = workspaces.find((w) => w.id === activeWsId) || workspaces[0];

  const openComposer = (opts?: { post?: PostRecord | null; localIso?: string; template?: PostTemplate | null }) => {
    setEditingPost(opts?.post ?? null);
    setComposerDate(opts?.localIso);
    setComposerTemplate(opts?.template ?? null);
    setComposerOpen(true);
  };

  const handleReschedule = async (postId: string, newLocalIso: string) => {
    try {
      const res = await api.post<{ dstNote?: string }>(`/api/posts/${postId}/reschedule`, {
        scheduledLocalIso: newLocalIso,
        scheduledTimezone: activeWorkspace?.timezone,
      });
      pushToast(res.dstNote || `Rescheduled to ${newLocalIso.replace('T', ' ')}.`, 'success');
      void refreshWorkspaceData();
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Reschedule failed.', 'error');
    }
  };

  const handleLogout = async () => {
    await api.post('/api/auth/logout');
    setUser(null);
    setWorkspaces([]);
    setActiveWsId('');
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

  const pageLabel = NAV_ITEMS.find((n) => n.id === route)?.label ?? 'Dashboard';

  return (
    <div className="app-shell">
      <div className={`sidebar-backdrop ${sidebarOpen ? 'open' : ''}`} onClick={() => setSidebarOpen(false)} />
      <aside className={`sidebar ${sidebarOpen ? 'open' : ''}`}>
        <div className="sidebar-brand">
          <div className="brand-mark">M</div>
          <div style={{ minWidth: 0 }}>
            <div className="brand-title">{appName}</div>
            <div className="brand-sub">Self-Hosted Studio</div>
          </div>
          <button
            className="icon-btn mobile-menu-btn"
            style={{ marginLeft: 'auto' }}
            onClick={() => setSidebarOpen(false)}
            aria-label="Close navigation"
          >
            <X size={18} />
          </button>
        </div>

        <div className="workspace-switcher">
          <div className="ws-label">Workspaces</div>
          {workspaces.map((ws) => (
            <button
              key={ws.id}
              className={`ws-btn ${ws.id === activeWorkspace?.id ? 'active' : ''}`}
              onClick={() => {
                setActiveWsId(ws.id);
                setSidebarOpen(false);
              }}
            >
              <span className="ws-dot" style={{ background: ws.accentColor }} />
              <span className="ws-name">{ws.name}</span>
            </button>
          ))}
        </div>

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
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {user.displayName}
            </span>
            <button className="icon-btn" onClick={() => void handleLogout()} title="Sign out" aria-label="Sign out">
              <LogOut size={15} />
            </button>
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
            {activeWorkspace && (
              <span className="tz-chip">
                {activeWorkspace.timezone} ({tzAbbreviation(activeWorkspace.timezone)})
              </span>
            )}
          </div>
          <div className="topbar-right">
            <div className="popover-wrap">
              <button
                className="icon-btn"
                aria-label="Notifications"
                onClick={() => setNotifOpen((o) => !o)}
              >
                <Bell size={18} />
                {unreadCount > 0 && <span className="badge-dot">{unreadCount}</span>}
              </button>
              {notifOpen && (
                <div className="popover">
                  <div className="row-between" style={{ padding: '10px 14px', borderBottom: '1px solid var(--border)' }}>
                    <strong>Notifications</strong>
                    {unreadCount > 0 && (
                      <button
                        className="btn btn-sm btn-ghost"
                        onClick={async () => {
                          await api.post('/api/notifications/read-all');
                          void refreshWorkspaceData();
                        }}
                      >
                        Mark all read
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
            <button className="btn btn-primary btn-sm" disabled={!activeWorkspace} onClick={() => openComposer()}>
              <Plus size={14} /> New Post
            </button>
          </div>
        </header>

        <main className="content">
          {!activeWorkspace ? (
            <div className="muted">Loading workspace…</div>
          ) : route === 'overview' ? (
            <OverviewPage
              workspace={activeWorkspace}
              data={overview}
              platforms={platforms}
              onNavigate={navigate}
              onCompose={() => openComposer()}
            />
          ) : route === 'calendar' ? (
            <CalendarView
              posts={posts}
              timezone={activeWorkspace.timezone}
              platformFilter={calFilter}
              onPlatformFilter={setCalFilter}
              onSelectPost={(p) => openComposer({ post: p })}
              onCreateAt={(localIso) => openComposer({ localIso })}
              onReschedule={(id, iso) => void handleReschedule(id, iso)}
            />
          ) : route === 'posts' ? (
            <PostsPage
              workspace={activeWorkspace}
              posts={posts}
              templates={templates}
              recurrences={recurrences}
              onEditPost={(p) => openComposer({ post: p })}
              onCompose={() => openComposer()}
              onUseTemplate={(tpl) => openComposer({ template: tpl })}
              onChanged={() => void refreshWorkspaceData()}
              onToast={pushToast}
            />
          ) : route === 'media' ? (
            <MediaPage
              workspace={activeWorkspace}
              media={media}
              onChanged={() => void refreshWorkspaceData()}
              onToast={pushToast}
            />
          ) : route === 'analytics' ? (
            <AnalyticsPage workspace={activeWorkspace} onToast={pushToast} />
          ) : route === 'accounts' ? (
            <AccountsPage
              workspace={activeWorkspace}
              platforms={platforms}
              accounts={accounts}
              onChanged={() => void refreshWorkspaceData()}
              onToast={pushToast}
            />
          ) : route === 'activity' ? (
            <ActivityPage workspace={activeWorkspace} onToast={pushToast} />
          ) : (
            <SettingsPage
              workspaces={workspaces}
              activeWorkspace={activeWorkspace}
              onWorkspacesChanged={() => void loadWorkspaces()}
              onToast={pushToast}
            />
          )}
        </main>
      </div>

      {composerOpen && activeWorkspace && (
        <ComposerModal
          workspace={activeWorkspace}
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
            void refreshWorkspaceData();
          }}
          onClose={() => setComposerOpen(false)}
        />
      )}

      <ToastContainer toasts={toasts} onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))} />
    </div>
  );
}
