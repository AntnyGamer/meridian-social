import { useId } from 'react';
import type { PlatformId, SupportTier } from '../types';

export const PLATFORM_META: Record<
  PlatformId,
  { name: string; short: string; color: string; bg: string }
> = {
  bluesky: { name: 'Bluesky', short: 'BS', color: '#0085FF', bg: '#E8F3FF' },
  youtube: { name: 'YouTube', short: 'YT', color: '#FF0000', bg: '#FEECEC' },
  facebook: { name: 'Facebook', short: 'FB', color: '#0866FF', bg: '#EBF3FE' },
  instagram: { name: 'Instagram', short: 'IG', color: '#C13584', bg: '#FCECF5' },
  threads: { name: 'Threads', short: 'TH', color: '#111111', bg: '#F1F2F4' },
  linkedin: { name: 'LinkedIn', short: 'LI', color: '#0A66C2', bg: '#E8F1FA' },
  reddit: { name: 'Reddit', short: 'RD', color: '#FF4500', bg: '#FFEEE8' },
  tiktok: { name: 'TikTok', short: 'TT', color: '#000000', bg: '#EAF9F7' },
  pinterest: { name: 'Pinterest', short: 'PN', color: '#E60023', bg: '#FDECEF' },
};

const ICON_PX: Record<'xs' | 'sm' | 'md', number> = { xs: 16, sm: 20, md: 26 };

export function PlatformIcon({ platform, size = 'sm' }: { platform: PlatformId; size?: 'xs' | 'sm' | 'md' }) {
  const px = ICON_PX[size];
  const uid = useId().replace(/:/g, '');

  switch (platform) {
    case 'bluesky':
      return (
        <svg width={px} height={px} viewBox="0 0 24 24" className="platform-svg" aria-hidden="true">
          <rect width="24" height="24" rx="6" fill="#0085FF" />
          <g transform="translate(3.6,3.8) scale(0.7)">
            <path
              fill="#FFFFFF"
              d="M12 10.8c-1.087-2.114-4.046-6.053-6.798-7.995C2.566.944 1.561 1.266.902 1.565.139 1.908 0 3.08 0 3.768c0 .69.378 5.65.624 6.479.815 2.736 3.713 3.66 6.383 3.364.136-.02.275-.039.415-.056-.138.022-.276.04-.415.056-3.912.58-7.387 2.005-2.83 7.078 5.013 5.19 6.87-1.113 7.823-4.308.953 3.195 2.05 9.271 7.733 4.308 4.267-4.308 1.172-6.498-2.74-7.078a8.741 8.741 0 0 1-.415-.056c.14.017.279.036.415.056 2.67.297 5.568-.628 6.383-3.364.246-.828.624-5.79.624-6.478 0-.69-.139-1.861-.902-2.206-.659-.298-1.664-.62-4.3 1.24C16.046 4.748 13.087 8.687 12 10.8z"
            />
          </g>
        </svg>
      );
    case 'youtube':
      return (
        <svg width={px} height={px} viewBox="0 0 24 24" className="platform-svg" aria-hidden="true">
          <rect x="0.5" y="3.5" width="23" height="17" rx="5" fill="#FF0000" />
          <path d="M10 8.5L16.2 12L10 15.5V8.5Z" fill="#FFFFFF" />
        </svg>
      );
    case 'facebook':
      return (
        <svg width={px} height={px} viewBox="0 0 24 24" className="platform-svg" aria-hidden="true">
          <circle cx="12" cy="12" r="11.5" fill="#0866FF" />
          <path
            fill="#FFFFFF"
            d="M15.12 13.28l.53-3.45h-3.31V7.59c0-.94.46-1.86 1.95-1.86h1.51V2.79s-1.37-.23-2.68-.23c-2.73 0-4.52 1.66-4.52 4.66v2.61H5.56v3.45h3.04v8.34a12.1 12.1 0 0 0 3.74 0v-8.34h2.78z"
          />
        </svg>
      );
    case 'instagram':
      return (
        <svg width={px} height={px} viewBox="0 0 24 24" className="platform-svg" aria-hidden="true">
          <defs>
            <linearGradient id={`ig-${uid}`} x1="0%" y1="100%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#FEDA75" />
              <stop offset="28%" stopColor="#FA7E1E" />
              <stop offset="55%" stopColor="#D62976" />
              <stop offset="80%" stopColor="#962FBF" />
              <stop offset="100%" stopColor="#4F5BD5" />
            </linearGradient>
          </defs>
          <rect width="24" height="24" rx="6.5" fill={`url(#ig-${uid})`} />
          <rect x="4.5" y="4.5" width="15" height="15" rx="4.2" fill="none" stroke="#FFFFFF" strokeWidth="1.9" />
          <circle cx="12" cy="12" r="3.6" fill="none" stroke="#FFFFFF" strokeWidth="1.9" />
          <circle cx="16.4" cy="7.6" r="1.15" fill="#FFFFFF" />
        </svg>
      );
    case 'threads':
      return (
        <svg width={px} height={px} viewBox="0 0 24 24" className="platform-svg" aria-hidden="true">
          <rect width="24" height="24" rx="6" fill="#101010" />
          <g transform="translate(3.8,3.6) scale(0.68)">
            <path
              fill="#FFFFFF"
              d="M12.186 24h-.007c-3.581-.024-6.334-1.205-8.184-3.509C2.35 18.44 1.5 15.586 1.472 12.01v-.017c.03-3.579.879-6.43 2.525-8.482C5.845 1.205 8.6.024 12.18 0h.014c2.746.02 5.043.725 6.826 2.098 1.677 1.29 2.858 3.13 3.509 5.467l-2.04.569c-1.104-3.96-3.898-5.984-8.304-6.015-2.91.022-5.11.936-6.54 2.717C4.307 6.504 3.616 8.914 3.589 12c.027 3.086.718 5.496 2.057 7.164 1.43 1.783 3.631 2.698 6.54 2.717 2.623-.02 4.358-.631 5.8-2.045 1.647-1.613 1.618-3.593 1.09-4.798-.31-.71-.873-1.3-1.634-1.75-.192 1.352-.622 2.446-1.284 3.272-.886 1.102-2.14 1.704-3.73 1.79-1.202.065-2.361-.218-3.259-.801-1.063-.689-1.685-1.74-1.752-2.964-.065-1.19.408-2.285 1.33-3.082.88-.76 2.119-1.207 3.583-1.291a13.853 13.853 0 0 1 3.02.142c-.126-.742-.375-1.332-.75-1.757-.513-.586-1.308-.883-2.359-.89h-.029c-.844 0-1.992.232-2.721 1.32L7.734 7.847c.98-1.454 2.568-2.256 4.478-2.256h.044c3.194.02 5.097 1.975 5.287 5.388.108.046.216.094.321.142 1.49.7 2.58 1.761 3.154 3.07.797 1.82.871 4.79-1.548 7.158-1.85 1.81-4.094 2.628-7.277 2.65Zm1.003-11.69c-.242 0-.487.007-.739.021-1.836.103-2.98.946-2.916 2.143.067 1.256 1.452 1.839 2.784 1.767 1.224-.065 2.818-.543 3.086-3.71a10.5 10.5 0 0 0-2.215-.221z"
            />
          </g>
        </svg>
      );
    case 'linkedin':
      return (
        <svg width={px} height={px} viewBox="0 0 24 24" className="platform-svg" aria-hidden="true">
          <rect width="24" height="24" rx="5" fill="#0A66C2" />
          <path
            fill="#FFFFFF"
            d="M7.6 18.6H4.7V9.4h2.9v9.2zM6.15 8.15a1.68 1.68 0 1 1 0-3.36 1.68 1.68 0 0 1 0 3.36zM19.3 18.6h-2.9v-4.5c0-1.07-.02-2.45-1.5-2.45-1.5 0-1.72 1.17-1.72 2.38v4.57h-2.9V9.4h2.78v1.26h.04c.39-.73 1.33-1.5 2.74-1.5 2.93 0 3.46 1.93 3.46 4.43v5.01z"
          />
        </svg>
      );
    case 'tiktok':
      return (
        <svg width={px} height={px} viewBox="0 0 24 24" className="platform-svg" aria-hidden="true">
          <rect width="24" height="24" rx="6" fill="#010101" />
          <g transform="translate(3.8,3.6) scale(0.68)">
            <path
              fill="#25F4EE"
              transform="translate(-0.75,-0.55)"
              d="M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-.93-.01 2.92.01 5.84-.02 8.75-.08 1.4-.54 2.79-1.35 3.94-1.31 1.92-3.58 3.17-5.91 3.21-1.43.08-2.86-.31-4.08-1.03-2.02-1.19-3.44-3.37-3.65-5.71-.02-.5-.03-1-.01-1.49.18-1.9 1.12-3.72 2.58-4.96 1.66-1.44 3.98-2.13 6.15-1.72.02 1.48-.04 2.96-.04 4.44-.99-.32-2.15-.23-3.02.37-.63.41-1.11 1.04-1.36 1.75-.21.51-.15 1.07-.14 1.61.24 1.64 1.82 3.02 3.5 2.87 1.12-.01 2.19-.66 2.77-1.61.19-.33.4-.67.41-1.06.1-1.79.06-3.57.07-5.36.01-4.03-.01-8.05.02-12.07z"
            />
            <path
              fill="#FE2C55"
              transform="translate(0.75,0.55)"
              d="M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-.93-.01 2.92.01 5.84-.02 8.75-.08 1.4-.54 2.79-1.35 3.94-1.31 1.92-3.58 3.17-5.91 3.21-1.43.08-2.86-.31-4.08-1.03-2.02-1.19-3.44-3.37-3.65-5.71-.02-.5-.03-1-.01-1.49.18-1.9 1.12-3.72 2.58-4.96 1.66-1.44 3.98-2.13 6.15-1.72.02 1.48-.04 2.96-.04 4.44-.99-.32-2.15-.23-3.02.37-.63.41-1.11 1.04-1.36 1.75-.21.51-.15 1.07-.14 1.61.24 1.64 1.82 3.02 3.5 2.87 1.12-.01 2.19-.66 2.77-1.61.19-.33.4-.67.41-1.06.1-1.79.06-3.57.07-5.36.01-4.03-.01-8.05.02-12.07z"
            />
            <path
              fill="#FFFFFF"
              d="M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-.93-.01 2.92.01 5.84-.02 8.75-.08 1.4-.54 2.79-1.35 3.94-1.31 1.92-3.58 3.17-5.91 3.21-1.43.08-2.86-.31-4.08-1.03-2.02-1.19-3.44-3.37-3.65-5.71-.02-.5-.03-1-.01-1.49.18-1.9 1.12-3.72 2.58-4.96 1.66-1.44 3.98-2.13 6.15-1.72.02 1.48-.04 2.96-.04 4.44-.99-.32-2.15-.23-3.02.37-.63.41-1.11 1.04-1.36 1.75-.21.51-.15 1.07-.14 1.61.24 1.64 1.82 3.02 3.5 2.87 1.12-.01 2.19-.66 2.77-1.61.19-.33.4-.67.41-1.06.1-1.79.06-3.57.07-5.36.01-4.03-.01-8.05.02-12.07z"
            />
          </g>
        </svg>
      );
    case 'pinterest':
      return (
        <svg width={px} height={px} viewBox="0 0 24 24" className="platform-svg" aria-hidden="true">
          <circle cx="12" cy="12" r="11.5" fill="#E60023" />
          <path
            fill="#FFFFFF"
            d="M12.02 5.2c-4.18 0-6.29 2.95-6.29 5.41 0 1.49.57 2.82 1.78 3.31.2.08.38 0 .44-.22.04-.15.13-.54.17-.71.06-.22.03-.3-.12-.49-.35-.41-.57-.95-.57-1.7 0-2.2 1.64-4.16 4.28-4.16 2.33 0 3.61 1.42 3.61 3.32 0 2.5-1.11 4.6-2.75 4.6-.91 0-1.59-.75-1.37-1.67.26-1.1.77-2.29.77-3.09 0-.71-.38-1.31-1.18-1.31-.93 0-1.68.96-1.68 2.25 0 .82.28 1.38.28 1.38l-1.12 4.74c-.33 1.41-.05 3.14-.03 3.31.02.1.14.13.2.05.08-.11 1.15-1.43 1.51-2.75.1-.37.59-2.29.59-2.29.29.55 1.14 1.04 2.04 1.04 2.69 0 4.52-2.45 4.52-5.73 0-2.48-2.1-4.8-5.29-4.8z"
          />
        </svg>
      );
    case 'reddit':
      return (
        <svg width={px} height={px} viewBox="0 0 24 24" className="platform-svg" aria-hidden="true">
          <circle cx="12" cy="12" r="11.5" fill="#FF4500" />
          <circle cx="12" cy="13.2" r="5" fill="#FFFFFF" />
          <circle cx="10.2" cy="12.9" r="0.9" fill="#FF4500" />
          <circle cx="13.8" cy="12.9" r="0.9" fill="#FF4500" />
          <path d="M12 8.2l1.1-3.1 2.7.6" fill="none" stroke="#FFFFFF" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="16.3" cy="5.8" r="1.1" fill="#FFFFFF" />
        </svg>
      );
  }
}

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
  if (!showName && size === 'xs') {
    return (
      <span className="platform-badge platform-badge-xs" title={m.name}>
        <PlatformIcon platform={platform} size="xs" />
      </span>
    );
  }
  return (
    <span
      className={`platform-badge platform-badge-${size}`}
      style={showName ? { color: m.color, background: m.bg } : { background: 'transparent', padding: 0 }}
      title={m.name}
    >
      <PlatformIcon platform={platform} size={size} />
      {showName && <span className="platform-badge-name">{m.name}</span>}
    </span>
  );
}

export function TierPill({ tier, label }: { tier: SupportTier; label?: string }) {
  const map: Record<SupportTier, { cls: string; fallback: string }> = {
    ready_free: { cls: 'pill-green', fallback: 'Free · Ready' },
    dev_mode_free: { cls: 'pill-blue', fallback: 'Free · Dev Mode' },
    approval_required: { cls: 'pill-amber', fallback: 'Approval Needed' },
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
    connected: { cls: 'pill-green', text: 'Connected' },
    sandbox: { cls: 'pill-amber', text: 'Sandbox / Trial' },
    expiring: { cls: 'pill-amber', text: 'Expiring Soon' },
    expired: { cls: 'pill-red', text: 'Expired' },
    needs_reconnect: { cls: 'pill-red', text: 'Reconnect' },
  };
  const entry = map[s] ?? { cls: 'pill-slate', text: s };
  return <span className={`pill ${entry.cls}`}>{entry.text}</span>;
}
