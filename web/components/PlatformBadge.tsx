import type { PlatformId, SupportTier } from '../types';

export const PLATFORM_META: Record<
  PlatformId,
  { name: string; short: string; color: string; bg: string }
> = {
  bluesky: { name: 'Bluesky', short: 'BS', color: '#0285FF', bg: '#E8F3FF' },
  youtube: { name: 'YouTube', short: 'YT', color: '#DC2626', bg: '#FEECEC' },
  facebook: { name: 'Facebook', short: 'FB', color: '#1877F2', bg: '#EBF3FE' },
  instagram: { name: 'Instagram', short: 'IG', color: '#C13584', bg: '#FCECF5' },
  threads: { name: 'Threads', short: 'TH', color: '#18181B', bg: '#F1F2F4' },
  linkedin: { name: 'LinkedIn', short: 'LI', color: '#0A66C2', bg: '#E8F1FA' },
  x: { name: 'X / Twitter', short: 'X', color: '#111827', bg: '#EFEFF2' },
  reddit: { name: 'Reddit', short: 'RD', color: '#D93A00', bg: '#FFEEE8' },
  tiktok: { name: 'TikTok', short: 'TT', color: '#111111', bg: '#EAF9F7' },
  pinterest: { name: 'Pinterest', short: 'PN', color: '#BD081C', bg: '#FDECEF' },
};

export function PlatformBadge({
  platform,
  size = 'sm',
  showName = false,
}: {
  platform: PlatformId;
  size?: 'xs' | 'sm' | 'md';
  showName?: boolean;
}) {
  const m = PLATFORM_META[platform] ?? { name: platform, short: '??', color: '#475569', bg: '#F1F5F9' };
  return (
    <span className={`platform-badge platform-badge-${size}`} style={{ color: m.color, background: m.bg }} title={m.name}>
      <span className="platform-glyph" style={{ background: m.color }}>
        {m.short}
      </span>
      {showName && <span className="platform-badge-name">{m.name}</span>}
    </span>
  );
}

export function TierPill({ tier, label }: { tier: SupportTier; label?: string }) {
  const map: Record<SupportTier, { cls: string; fallback: string }> = {
    ready_free: { cls: 'pill-green', fallback: 'Free · Ready' },
    dev_mode_free: { cls: 'pill-blue', fallback: 'Free · Dev Mode' },
    approval_required: { cls: 'pill-amber', fallback: 'Approval Needed' },
    paid_credits: { cls: 'pill-orange', fallback: 'Paid Credits' },
    policy_closed: { cls: 'pill-red', fallback: 'API Closed' },
  };
  const info = map[tier] ?? { cls: 'pill-slate', fallback: tier };
  return <span className={`pill ${info.cls}`}>{label || info.fallback}</span>;
}

export function StatusPill({ status }: { status?: string }) {
  const s = status || 'draft';
  const map: Record<string, { cls: string; text: string }> = {
    draft: { cls: 'pill-slate', text: 'Draft' },
    scheduled: { cls: 'pill-blue', text: 'Scheduled' },
    leased: { cls: 'pill-blue', text: 'Queued' },
    publishing: { cls: 'pill-blue', text: 'Publishing…' },
    published: { cls: 'pill-green', text: 'Published' },
    partial: { cls: 'pill-amber', text: 'Partial' },
    failed: { cls: 'pill-red', text: 'Failed' },
    paused: { cls: 'pill-slate', text: 'Paused' },
    cancelled: { cls: 'pill-slate', text: 'Cancelled' },
    manual_required: { cls: 'pill-amber', text: 'Manual Handoff' },
    blocked_budget: { cls: 'pill-orange', text: 'Spend Cap' },
    connected: { cls: 'pill-green', text: 'Connected' },
    sandbox: { cls: 'pill-amber', text: 'Sandbox / Trial' },
    expiring: { cls: 'pill-amber', text: 'Expiring Soon' },
    expired: { cls: 'pill-red', text: 'Expired' },
    needs_reconnect: { cls: 'pill-red', text: 'Reconnect' },
  };
  const entry = map[s] ?? { cls: 'pill-slate', text: s };
  return <span className={`pill ${entry.cls}`}>{entry.text}</span>;
}
