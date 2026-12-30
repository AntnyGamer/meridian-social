import { useState, useMemo } from 'react';
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import type { PlatformId, PostRecord } from '../types';
import { tzAbbreviation, utcToDateStrInTz, utcToHourInTz } from '../utils/time';
import { PlatformBadge, PLATFORM_META } from './PlatformBadge';

type CalMode = 'month' | 'week' | 'day';

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function addDays(dateStr: string, delta: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

function getTodayInTz(tz: string): string {
  return utcToDateStrInTz(new Date().toISOString(), tz);
}

export function CalendarView({
  posts,
  timezone,
  platformFilter,
  availablePlatforms,
  onPlatformFilter,
  onSelectPost,
  onCreateAt,
  onReschedule,
}: {
  posts: PostRecord[];
  timezone: string;
  platformFilter: string;
  availablePlatforms?: PlatformId[];
  onPlatformFilter: (p: string) => void;
  onSelectPost: (post: PostRecord) => void;
  onCreateAt: (localIso: string) => void;
  onReschedule: (postId: string, newLocalIso: string) => void;
}) {
  const [mode, setMode] = useState<CalMode>('month');
  const todayStr = useMemo(() => getTodayInTz(timezone), [timezone]);
  const [anchorDate, setAnchorDate] = useState(todayStr);
  const [dragPostId, setDragPostId] = useState<string | null>(null);
  const [dragOverKey, setDragOverKey] = useState<string | null>(null);

  const visiblePosts = useMemo(
    () =>
      posts.filter((p) => {
        if (!p.scheduledAtUtc) return false;
        if (platformFilter !== 'all' && !p.targets.some((t) => t.platform === platformFilter)) return false;
        return true;
      }),
    [posts, platformFilter]
  );

  const postsByDate = useMemo(() => {
    const map = new Map<string, PostRecord[]>();
    for (const p of visiblePosts) {
      const ds = utcToDateStrInTz(p.scheduledAtUtc!, timezone);
      const list = map.get(ds) ?? [];
      list.push(p);
      map.set(ds, list);
    }
    return map;
  }, [visiblePosts, timezone]);

  const navigate = (dir: -1 | 1) => {
    const [y, m] = anchorDate.split('-').map(Number);
    if (mode === 'month') {
      const dt = new Date(Date.UTC(y, m - 1 + dir, 1));
      setAnchorDate(`${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-01`);
    } else if (mode === 'week') {
      setAnchorDate(addDays(anchorDate, dir * 7));
    } else {
      setAnchorDate(addDays(anchorDate, dir));
    }
  };

  const monthCells = useMemo(() => {
    const [y, m] = anchorDate.split('-').map(Number);
    const first = new Date(Date.UTC(y, m - 1, 1));
    const startOffset = first.getUTCDay();
    const start = addDays(`${y}-${String(m).padStart(2, '0')}-01`, -startOffset);
    return Array.from({ length: 42 }, (_, i) => {
      const ds = addDays(start, i);
      return { dateStr: ds, day: Number(ds.slice(8, 10)), inMonth: Number(ds.slice(5, 7)) === m };
    });
  }, [anchorDate]);

  const weekDates = useMemo(() => {
    const [y, m, d] = anchorDate.split('-').map(Number);
    const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    const sunday = addDays(anchorDate, -wd);
    return Array.from({ length: 7 }, (_, i) => addDays(sunday, i));
  }, [anchorDate]);

  const headingLabel = useMemo(() => {
    const [y, m, d] = anchorDate.split('-').map(Number);
    const ref = new Date(Date.UTC(y, m - 1, d, 12));
    if (mode === 'month') {
      return new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(ref);
    }
    if (mode === 'week') {
      const fmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
      const fmtYear = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
      const [sy, sm, sd] = weekDates[0].split('-').map(Number);
      const [ey, em, ed] = weekDates[6].split('-').map(Number);
      return `${fmt.format(new Date(Date.UTC(sy, sm - 1, sd, 12)))} – ${fmtYear.format(new Date(Date.UTC(ey, em - 1, ed, 12)))}`;
    }
    return new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(ref);
  }, [anchorDate, mode, weekDates]);

  const handleDropOnDate = (dateStr: string, forcedHour?: string) => {
    setDragOverKey(null);
    if (!dragPostId) return;
    const post = posts.find((p) => p.id === dragPostId);
    setDragPostId(null);
    if (!post) return;
    const keepTime = forcedHour ?? (post.scheduledLocalIso?.slice(11, 16) || '09:00');
    onReschedule(post.id, `${dateStr}T${keepTime}`);
  };

  const renderChip = (p: PostRecord) => {
    const label = p.title || p.baseContent.slice(0, 42) || 'Untitled';
    const timeStr = p.scheduledLocalIso?.slice(11, 16) || '';
    const canDrag = p.status === 'draft' || p.status === 'scheduled';
    return (
      <button
        key={p.id}
        type="button"
        draggable={canDrag}
        onDragStart={(e) => {
          if (!canDrag) {
            e.preventDefault();
            return;
          }
          setDragPostId(p.id);
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', p.id);
        }}
        onDragEnd={() => {
          setDragPostId(null);
          setDragOverKey(null);
        }}
        onClick={(e) => {
          e.stopPropagation();
          onSelectPost(p);
        }}
        className={`cal-post-chip status-${p.status}`}
        style={{ cursor: canDrag ? undefined : 'pointer' }}
        title={canDrag ? `${label} — drag to reschedule` : `${label} — click to view`}
      >
        <div className="cal-post-chip-title">{label}</div>
        <div className="cal-post-chip-meta">
          <span>{timeStr}</span>
          <span className="row" style={{ gap: 2 }}>
            {p.targets.slice(0, 4).map((t, i) => (
              <PlatformBadge key={`${t.platform}-${i}`} platform={t.platform} size="xs" />
            ))}
          </span>
        </div>
      </button>
    );
  };

  return (
    <div>
      <div className="cal-toolbar">
        <div className="row">
          <button className="btn btn-sm" onClick={() => navigate(-1)} aria-label="Previous">
            <ChevronLeft size={15} />
          </button>
          <button className="btn btn-sm" onClick={() => setAnchorDate(todayStr)}>Today</button>
          <button className="btn btn-sm" onClick={() => navigate(1)} aria-label="Next">
            <ChevronRight size={15} />
          </button>
          <strong style={{ fontSize: 15, marginLeft: 6 }}>{headingLabel}</strong>
          <span className="pill pill-slate">{tzAbbreviation(timezone)}</span>
        </div>
        <div className="row">
          <select
            className="select"
            style={{ width: 145, padding: '5px 8px', fontSize: 12.5 }}
            value={platformFilter}
            onChange={(e) => onPlatformFilter(e.target.value)}
          >
            <option value="all">All channels</option>
            {(availablePlatforms && availablePlatforms.length > 0
              ? availablePlatforms
              : (Object.keys(PLATFORM_META) as PlatformId[])
            ).map((pid) => (
              <option key={pid} value={pid}>{PLATFORM_META[pid].name}</option>
            ))}
          </select>
          <div className="row" style={{ gap: 0, border: '1px solid var(--border-strong)', borderRadius: 7, overflow: 'hidden' }}>
            {(['month', 'week', 'day'] as CalMode[]).map((m) => (
              <button
                key={m}
                className="btn btn-sm"
                style={{
                  border: 'none',
                  borderRadius: 0,
                  background: mode === m ? 'var(--accent)' : 'var(--surface)',
                  color: mode === m ? '#fff' : 'var(--text-muted)',
                  textTransform: 'capitalize',
                }}
                onClick={() => setMode(m)}
              >
                {m}
              </button>
            ))}
          </div>
        </div>
      </div>

      {mode === 'month' && (
        <div className="cal-month-grid">
          {DOW.map((d) => (
            <div key={d} className="cal-dow">{d}</div>
          ))}
          {monthCells.map((cell) => {
            const list = postsByDate.get(cell.dateStr) || [];
            const isOver = dragOverKey === cell.dateStr;
            return (
              <div
                key={cell.dateStr}
                className={`cal-cell ${cell.inMonth ? '' : 'other-month'} ${cell.dateStr === todayStr ? 'today' : ''} ${isOver ? 'drag-over' : ''}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOverKey(cell.dateStr);
                }}
                onDragLeave={() => setDragOverKey((k) => (k === cell.dateStr ? null : k))}
                onDrop={(e) => {
                  e.preventDefault();
                  handleDropOnDate(cell.dateStr);
                }}
                onClick={() => onCreateAt(`${cell.dateStr}T09:00`)}
              >
                <div className="cal-day-head">
                  <span className="cal-day-num">{cell.day}</span>
                  <Plus size={12} className="faint" />
                </div>
                {list.slice(0, 4).map(renderChip)}
                {list.length > 4 && (
                  <div className="faint" style={{ fontSize: 10.5, fontWeight: 600 }}>
                    +{list.length - 4} more
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {mode === 'week' && (
        <div className="cal-week-grid">
          {weekDates.map((ds, i) => {
            const list = postsByDate.get(ds) || [];
            const isOver = dragOverKey === ds;
            return (
              <div
                key={ds}
                className={`cal-week-col ${isOver ? 'drag-over' : ''}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOverKey(ds);
                }}
                onDragLeave={() => setDragOverKey((k) => (k === ds ? null : k))}
                onDrop={(e) => {
                  e.preventDefault();
                  handleDropOnDate(ds);
                }}
                onClick={() => onCreateAt(`${ds}T09:00`)}
              >
                <div className="row-between" style={{ borderBottom: '1px solid var(--border)', paddingBottom: 6 }}>
                  <div>
                    <div className="faint" style={{ fontSize: 10.5, fontWeight: 700 }}>{DOW[i]}</div>
                    <strong style={{ color: ds === todayStr ? 'var(--accent)' : 'var(--text)' }}>{ds.slice(5)}</strong>
                  </div>
                  <Plus size={14} className="faint" />
                </div>
                {list.map(renderChip)}
              </div>
            );
          })}
        </div>
      )}

      {mode === 'day' && (
        <div className="cal-day-timeline">
          {Array.from({ length: 18 }, (_, i) => i + 6).map((hour) => {
            const key = `${anchorDate}T${String(hour).padStart(2, '0')}:00`;
            const list = (postsByDate.get(anchorDate) || []).filter(
              (p) => utcToHourInTz(p.scheduledAtUtc!, timezone) === hour
            );
            const hLabel = `${hour % 12 === 0 ? 12 : hour % 12}:00 ${hour >= 12 ? 'PM' : 'AM'}`;
            const isOver = dragOverKey === key;
            return (
              <div
                key={key}
                className={`cal-hour-row ${isOver ? 'drag-over' : ''}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOverKey(key);
                }}
                onDragLeave={() => setDragOverKey((k) => (k === key ? null : k))}
                onDrop={(e) => {
                  e.preventDefault();
                  handleDropOnDate(anchorDate, `${String(hour).padStart(2, '0')}:00`);
                }}
                onClick={() => onCreateAt(key)}
              >
                <div className="cal-hour-label">{hLabel}</div>
                <div className="cal-hour-slot">
                  {list.map((p) => (
                    <div key={p.id} style={{ width: 250 }}>{renderChip(p)}</div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
