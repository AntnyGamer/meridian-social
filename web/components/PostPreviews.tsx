import type { MediaAsset, PlatformId } from '../types';
import { PLATFORM_META } from './PlatformBadge';

interface PreviewProps {
  platform: PlatformId;
  accountName: string;
  accountHandle: string;
  title: string;
  caption: string;
  hashtags: string[];
  link: string;
  media: MediaAsset[];
  options: Record<string, unknown>;
}

export function PostPreviewCard({
  platform,
  accountName,
  accountHandle,
  title,
  caption,
  hashtags,
  link,
  media,
  options,
}: PreviewProps) {
  const meta = PLATFORM_META[platform];
  const tagLine = hashtags
    .map((h) => h.trim())
    .filter(Boolean)
    .map((h) => (h.startsWith('#') ? h : `#${h}`))
    .filter((t) => !caption.toLowerCase().includes(t.toLowerCase()))
    .join(' ');
  const fullText = [caption.trim(), tagLine].filter(Boolean).join('\n\n');
  const firstMedia = media[0];
  const rawWords = (accountName || meta.name).trim().split(/\s+/).filter(Boolean);
  const initials =
    rawWords.length >= 2
      ? `${rawWords[0][0]}${rawWords[rawWords.length - 1][0]}`.toUpperCase()
      : (rawWords[0] || meta.short).slice(0, 2).toUpperCase();

  return (
    <div className="preview-card">
      <div className="preview-head">
        {platform !== 'reddit' && accountName === 'The Moral Coalition' ? (
          <img src="/brand/tmc-logo.webp" alt={accountName} className="preview-avatar preview-avatar-img" />
        ) : (
          <div className="preview-avatar" style={{ background: meta.bg, color: meta.color }}>
            {initials}
          </div>
        )}
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontWeight: 700, fontSize: 13 }}>
            {platform === 'reddit'
              ? `r/${String(options.subreddit || 'subreddit')}`
              : accountName || meta.name}
          </div>
          <div className="faint" style={{ fontSize: 11.5 }}>
            {platform === 'reddit'
              ? `Posted by ${accountHandle || 'u/account'} · just now`
              : `${accountHandle ? `@${accountHandle.replace(/^@/, '')}` : meta.name} · Scheduled preview`}
          </div>
        </div>
        <span className="pill pill-slate">{meta.name}</span>
      </div>

      {/* Reddit / YouTube / Pinterest Title */}
      {(platform === 'reddit' || platform === 'youtube' || platform === 'pinterest') && title && (
        <div style={{ padding: '11px 13px 0', fontWeight: 700, fontSize: 15 }}>
          {title}
          {platform === 'reddit' && Boolean(options.flairText) && (
            <span className="pill pill-blue" style={{ marginLeft: 8, verticalAlign: 'middle' }}>
              {String(options.flairText)}
            </span>
          )}
          {platform === 'youtube' && Boolean(options.isShort) && (
            <span className="pill pill-red" style={{ marginLeft: 8, verticalAlign: 'middle' }}>
              Short
            </span>
          )}
        </div>
      )}

      {/* TikTok / YouTube / Instagram / Pinterest media-first layout */}
      {(platform === 'instagram' || platform === 'tiktok' || platform === 'youtube' || platform === 'pinterest') && firstMedia && (
        <div style={{ marginTop: title ? 8 : 0, position: 'relative' }}>
          {firstMedia.kind === 'video' ? (
            <video src={firstMedia.url} className="preview-media" controls muted />
          ) : (
            <img src={firstMedia.url} alt={firstMedia.altText || ''} className="preview-media" />
          )}
          {media.length > 1 && (
            <span
              className="pill"
              style={{
                position: 'absolute',
                top: 8,
                right: 8,
                background: 'rgba(17,24,39,0.75)',
                color: '#fff',
              }}
            >
              1 / {media.length}
            </span>
          )}
        </div>
      )}

      {/* Body text */}
      <div className="preview-body">
        {fullText || <span className="faint">Write a caption to see the live {meta.name} preview…</span>}
        {platform === 'threads' && link && !fullText.includes(link) && (
          <div className="muted mt-2">{link}</div>
        )}
      </div>

      {/* Text-first platforms media */}
      {!(platform === 'instagram' || platform === 'tiktok' || platform === 'youtube' || platform === 'pinterest') && firstMedia && (
        <div>
          {firstMedia.kind === 'video' ? (
            <video src={firstMedia.url} className="preview-media" controls muted />
          ) : firstMedia.kind === 'image' ? (
            <img src={firstMedia.url} alt={firstMedia.altText || ''} className="preview-media" />
          ) : (
            <div className="preview-link-box">PDF Document: {firstMedia.filename}</div>
          )}
          {media.length > 1 && (
            <div className="faint" style={{ padding: '4px 13px 8px', fontSize: 11.5 }}>
              + {media.length - 1} more attachment(s)
            </div>
          )}
        </div>
      )}

      {/* Link Card */}
      {link && ['facebook', 'linkedin', 'bluesky', 'reddit', 'pinterest'].includes(platform) && (
        <div className="preview-link-box">
          <div style={{ fontWeight: 600, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {link.replace(/^https?:\/\//, '')}
          </div>
          {platform === 'pinterest' && Boolean(options.boardName) && (
            <div className="faint">Board: {String(options.boardName)}</div>
          )}
        </div>
      )}

      {/* Platform compliance footers */}
      {platform === 'tiktok' && (
        <div className="faint" style={{ padding: '8px 13px', borderTop: '1px solid var(--border)', fontSize: 11 }}>
          Privacy: <strong>{String(options.privacyLevel || 'Not selected (required)')}</strong>
          {options.brandContent ? ' · Paid partnership' : ''}
          {options.brandOrganic ? ' · Own brand' : ''}
        </div>
      )}
    </div>
  );
}
