import type { MediaAsset, PlatformId } from '../types';

export function countGraphemes(text: string): number {
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    const seg = new Intl.Segmenter('en', { granularity: 'grapheme' });
    let count = 0;
    for (const _ of seg.segment(text)) count++;
    return count;
  }
  return [...text].length;
}

export function composeCaptionWithHashtags(caption: string, hashtags: string[]): string {
  const cleaned = hashtags
    .map((h) => h.trim())
    .filter(Boolean)
    .map((h) => (h.startsWith('#') ? h : `#${h}`))
    .filter((tag) => !caption.toLowerCase().includes(tag.toLowerCase()));
  if (cleaned.length === 0) return caption.trim();
  const sep = caption.trim() ? '\n\n' : '';
  return `${caption.trim()}${sep}${cleaned.join(' ')}`;
}

export function effectiveCharCount(platform: PlatformId, text: string, link: string): number {
  const combined = link && !text.includes(link) ? `${text}\n\n${link}`.trim() : text;
  if (platform === 'bluesky') return countGraphemes(combined);
  return combined.length;
}

export function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

const MIME_LABELS: Record<string, string> = {
  'image/jpeg': 'JPEG',
  'image/png': 'PNG',
  'image/gif': 'GIF',
  'image/webp': 'WebP',
  'video/mp4': 'MP4',
  'video/quicktime': 'MOV',
  'video/webm': 'WebM',
  'application/pdf': 'PDF',
};

interface ClientMediaRule {
  label: string;
  maxText: number;
  allowedImageMimes?: string[];
  maxImageBytes?: number;
  minImageWidth?: number;
  minImageHeight?: number;
  maxImageDim?: number;
  maxImagePixels?: number;
  minImageAspect?: number;
  maxImageAspect?: number;
  allowedVideoMimes?: string[];
  maxVideoBytes?: number;
  maxDocBytes?: number;
  allowPdf?: boolean;
  maxImages?: number;
  maxVideos?: number;
  maxTotalItems?: number;
  allowMixImageVideo?: boolean;
  exactVideoCount?: number;
  requireMedia?: boolean;
  requireTitle?: boolean;
  maxTitle?: number;
}

const PLATFORM_RULES: Record<PlatformId, ClientMediaRule> = {
  bluesky: {
    label: 'Bluesky',
    maxText: 300,
    allowedImageMimes: ['image/jpeg', 'image/png', 'image/webp'],
    maxImageBytes: 2 * 1024 * 1024,
    maxImageDim: 4000,
    maxImages: 10,
    allowedVideoMimes: ['video/mp4', 'video/quicktime', 'video/webm'],
    maxVideoBytes: 300 * 1024 * 1024,
    maxVideos: 1,
    allowMixImageVideo: false,
  },
  youtube: {
    label: 'YouTube',
    maxText: 5000,
    maxImages: 0,
    exactVideoCount: 1,
    allowedVideoMimes: ['video/mp4', 'video/quicktime', 'video/webm'],
    maxVideoBytes: 4096 * 1024 * 1024,
    requireMedia: true,
    requireTitle: true,
    maxTitle: 100,
  },
  facebook: {
    label: 'Facebook',
    maxText: 63206,
    allowedImageMimes: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'],
    maxImageBytes: 10 * 1024 * 1024,
    minImageWidth: 200,
    minImageHeight: 200,
    maxImages: 10,
    allowedVideoMimes: ['video/mp4', 'video/quicktime'],
    maxVideoBytes: 1024 * 1024 * 1024,
    maxVideos: 1,
    allowMixImageVideo: false,
  },
  instagram: {
    label: 'Instagram',
    maxText: 2200,
    allowedImageMimes: ['image/jpeg'],
    maxImageBytes: 8 * 1024 * 1024,
    minImageWidth: 320,
    minImageAspect: 0.8,
    maxImageAspect: 1.91,
    allowedVideoMimes: ['video/mp4', 'video/quicktime'],
    maxVideoBytes: 300 * 1024 * 1024,
    maxTotalItems: 10,
    requireMedia: true,
  },
  threads: {
    label: 'Threads',
    maxText: 500,
    allowedImageMimes: ['image/jpeg', 'image/png'],
    maxImageBytes: 8 * 1024 * 1024,
    minImageWidth: 320,
    minImageAspect: 0.1,
    maxImageAspect: 10,
    allowedVideoMimes: ['video/mp4', 'video/quicktime'],
    maxVideoBytes: 1024 * 1024 * 1024,
    maxTotalItems: 20,
  },
  linkedin: {
    label: 'LinkedIn',
    maxText: 3000,
    allowedImageMimes: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'],
    maxImageBytes: 5 * 1024 * 1024,
    maxImagePixels: 36_152_320,
    minImageAspect: 0.8,
    maxImageAspect: 3.0,
    maxImages: 20,
    maxVideos: 0,
    allowPdf: true,
    maxDocBytes: 100 * 1024 * 1024,
  },
  tiktok: {
    label: 'TikTok',
    maxText: 2200,
    allowedImageMimes: ['image/jpeg', 'image/webp'],
    maxImageBytes: 20 * 1024 * 1024,
    maxImages: 35,
    allowedVideoMimes: ['video/mp4', 'video/quicktime', 'video/webm'],
    maxVideoBytes: 4096 * 1024 * 1024,
    maxVideos: 1,
    allowMixImageVideo: false,
    requireMedia: true,
  },
  pinterest: {
    label: 'Pinterest',
    maxText: 500,
    allowedImageMimes: ['image/jpeg', 'image/png'],
    maxImageBytes: 20 * 1024 * 1024,
    maxImages: 1,
    maxVideos: 0,
    requireMedia: true,
    maxTitle: 100,
  },
};

function fmtMimes(mimes: string[]): string {
  const labels = mimes.map((m) => MIME_LABELS[m] || m);
  return labels.length <= 1 ? labels[0] || '' : `${labels.slice(0, -1).join(', ')} or ${labels[labels.length - 1]}`;
}

export function validateTargetDraftClient(params: {
  platform: PlatformId;
  title: string;
  captionWithTags: string;
  link: string;
  media: MediaAsset[];
  options: Record<string, unknown>;
  tiktokAudited?: boolean;
}): string[] {
  const r = PLATFORM_RULES[params.platform];
  const errors: string[] = [];
  const { media, title, captionWithTags, link, options } = params;
  const images = media.filter((m) => m.kind === 'image');
  const videos = media.filter((m) => m.kind === 'video');
  const docs = media.filter((m) => m.kind === 'document');

  const count = effectiveCharCount(params.platform, captionWithTags, link);
  if (count > r.maxText) {
    errors.push(`${r.label} text exceeds ${r.maxText} characters (${count}).`);
  }
  if (!r.requireMedia && !captionWithTags.trim() && !link.trim() && media.length === 0) {
    errors.push(`${r.label} requires text, a link, or media.`);
  }
  if (r.requireMedia && media.length === 0) {
    errors.push(`${r.label} requires media.`);
  }
  if (r.requireTitle && !title.trim()) {
    errors.push(`${r.label} requires a title.`);
  }
  if (r.maxTitle && title.trim().length > r.maxTitle) {
    errors.push(`${r.label} title must be ${r.maxTitle} characters or fewer.`);
  }

  if (!r.allowPdf && docs.length > 0) errors.push(`${r.label} does not support PDF documents.`);
  if (r.allowPdf && docs.length > 1) errors.push(`${r.label} supports at most 1 PDF document.`);
  if (r.allowPdf && docs.length > 0 && (images.length > 0 || videos.length > 0)) {
    errors.push(`${r.label} cannot mix a PDF with images or video.`);
  }
  if (r.maxDocBytes) {
    for (const d of docs) {
      if (d.sizeBytes > r.maxDocBytes) {
        errors.push(`"${d.filename}" exceeds ${r.label}'s ${Math.round(r.maxDocBytes / 1024 / 1024)} MB PDF limit.`);
      }
    }
  }

  if (r.exactVideoCount !== undefined && videos.length !== r.exactVideoCount) {
    errors.push(`${r.label} requires exactly ${r.exactVideoCount} video file.`);
  }
  if (r.maxVideos === 0 && videos.length > 0) errors.push(`${r.label} does not support video uploads here.`);
  else if (r.maxVideos !== undefined && videos.length > r.maxVideos) errors.push(`${r.label} supports at most ${r.maxVideos} video.`);
  if (r.maxImages === 0 && images.length > 0) errors.push(`${r.label} does not support image attachments.`);
  else if (r.maxImages !== undefined && images.length > r.maxImages) errors.push(`${r.label} supports up to ${r.maxImages} image${r.maxImages === 1 ? '' : 's'}.`);
  if (r.maxTotalItems !== undefined && media.length > r.maxTotalItems) errors.push(`${r.label} supports up to ${r.maxTotalItems} media items.`);
  if (r.allowMixImageVideo === false && images.length > 0 && videos.length > 0) {
    errors.push(`${r.label} cannot mix images and video.`);
  }

  for (const img of images) {
    if (r.allowedImageMimes && !r.allowedImageMimes.includes(img.mimeType)) {
      errors.push(`"${img.filename}" is ${MIME_LABELS[img.mimeType] || img.mimeType} — ${r.label} only accepts ${fmtMimes(r.allowedImageMimes)} images.`);
    }
    if (r.maxImageBytes && img.sizeBytes > r.maxImageBytes) {
      errors.push(`"${img.filename}" exceeds ${r.label}'s ${Math.round(r.maxImageBytes / 1024 / 1024)} MB image limit.`);
    }
    if (img.width && img.height) {
      if (r.minImageWidth && img.width < r.minImageWidth) {
        errors.push(`"${img.filename}" is ${img.width}px wide — ${r.label} requires at least ${r.minImageWidth}px.`);
      }
      if (r.minImageHeight && img.height < r.minImageHeight) {
        errors.push(`"${img.filename}" is ${img.height}px tall — ${r.label} requires at least ${r.minImageHeight}px.`);
      }
      if (r.maxImageDim && (img.width > r.maxImageDim || img.height > r.maxImageDim)) {
        errors.push(`"${img.filename}" (${img.width}×${img.height}) exceeds ${r.label}'s ${r.maxImageDim}px max.`);
      }
      if (r.maxImagePixels && img.width * img.height > r.maxImagePixels) {
        errors.push(`"${img.filename}" exceeds ${r.label}'s ${Math.round(r.maxImagePixels / 1_000_000)} MP limit.`);
      }
      const ratio = img.width / img.height;
      if (r.minImageAspect && ratio < r.minImageAspect - 0.01) {
        errors.push(`"${img.filename}" (${img.width}×${img.height}) is too tall for ${r.label} (min ratio ${r.minImageAspect}:1).`);
      }
      if (r.maxImageAspect && ratio > r.maxImageAspect + 0.01) {
        errors.push(`"${img.filename}" (${img.width}×${img.height}) is too wide for ${r.label} (max ratio ${r.maxImageAspect}:1).`);
      }
    }
  }

  for (const vid of videos) {
    if (r.allowedVideoMimes && !r.allowedVideoMimes.includes(vid.mimeType)) {
      errors.push(`"${vid.filename}" is ${MIME_LABELS[vid.mimeType] || vid.mimeType} — ${r.label} only accepts ${fmtMimes(r.allowedVideoMimes)} videos.`);
    }
    if (r.maxVideoBytes && vid.sizeBytes > r.maxVideoBytes) {
      errors.push(`"${vid.filename}" exceeds ${r.label}'s ${Math.round(r.maxVideoBytes / 1024 / 1024)} MB video limit.`);
    }
  }

  if (params.platform === 'tiktok') {
    const priv = String(options.privacyLevel || '');
    if (!priv) errors.push('Choose a TikTok privacy level.');
    else if (!params.tiktokAudited && priv !== 'SELF_ONLY') {
      errors.push('TikTok is private-only (SELF_ONLY) until approved.');
    }
    if (!options.confirmedDisclosure) errors.push('Confirm TikTok posting consent & disclosure.');
  }
  if (params.platform === 'pinterest' && !options.boardId) {
    errors.push('Select a Pinterest Board ID.');
  }

  return errors;
}
