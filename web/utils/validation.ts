import type { PlatformId } from '../types';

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
