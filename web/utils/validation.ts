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

export function effectiveCharCount(platform: PlatformId, text: string, link: string): number {
  const combined = link && !text.includes(link) ? `${text}\n\n${link}`.trim() : text;
  if (platform === 'bluesky') return countGraphemes(combined);
  if (platform === 'x') return combined.replace(/https?:\/\/[^\s]+/g, 'x'.repeat(23)).length;
  return combined.length;
}

export function estimateXCostDollars(caption: string, link: string): { dollars: string; hasUrl: boolean } {
  const hasUrl = /https?:\/\/[^\s]+/i.test(`${caption} ${link}`);
  return { dollars: hasUrl ? '0.200' : '0.015', hasUrl };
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
