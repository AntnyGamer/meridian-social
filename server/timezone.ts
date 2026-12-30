/**
 * Strict IANA timezone & DST utilities powered by standard Intl.DateTimeFormat.
 * Zero external timezone library required (ICU tzdata is bundled in Node.js 26 LTS).
 */

export interface LocalDateTimeParts {
  year: number;
  month: number; // 1..12
  day: number; // 1..31
  hour: number; // 0..23
  minute: number; // 0..59
  second: number; // 0..59
  weekday: number; // 0 (Sun) .. 6 (Sat)
}

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getFormatter(tz: string): Intl.DateTimeFormat {
  let fmt = formatterCache.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      weekday: 'short',
    });
    formatterCache.set(tz, fmt);
  }
  return fmt;
}

export function isValidTimeZone(tz: string): boolean {
  if (!tz || typeof tz !== 'string') return false;
  try {
    getFormatter(tz);
    return true;
  } catch {
    return false;
  }
}

export function utcToLocalParts(utcDate: Date, timeZone: string): LocalDateTimeParts {
  const parts = getFormatter(timeZone).formatToParts(utcDate);
  const out: Partial<LocalDateTimeParts> = {};
  for (const part of parts) {
    if (part.type === 'year') out.year = Number.parseInt(part.value, 10);
    else if (part.type === 'month') out.month = Number.parseInt(part.value, 10);
    else if (part.type === 'day') out.day = Number.parseInt(part.value, 10);
    else if (part.type === 'hour') out.hour = Number.parseInt(part.value, 10) % 24;
    else if (part.type === 'minute') out.minute = Number.parseInt(part.value, 10);
    else if (part.type === 'second') out.second = Number.parseInt(part.value, 10);
    else if (part.type === 'weekday') out.weekday = WEEKDAY_MAP[part.value] ?? 0;
  }
  return out as LocalDateTimeParts;
}

/**
 * Computes timezone offset in milliseconds (local - UTC) at a given UTC instant.
 * Example: America/New_York EST = -5h (-18_000_000), EDT = -4h (-14_400_000).
 */
export function getTimeZoneOffsetMs(utcDate: Date, timeZone: string): number {
  const local = utcToLocalParts(utcDate, timeZone);
  const localAsUtc = Date.UTC(
    local.year,
    local.month - 1,
    local.day,
    local.hour,
    local.minute,
    local.second
  );
  const utcTruncated = Math.floor(utcDate.getTime() / 1000) * 1000;
  return localAsUtc - utcTruncated;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatLocalIso(parts: Pick<LocalDateTimeParts, 'year' | 'month' | 'day' | 'hour' | 'minute'>): string {
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}T${pad2(parts.hour)}:${pad2(parts.minute)}`;
}

export function formatLocalDate(parts: Pick<LocalDateTimeParts, 'year' | 'month' | 'day'>): string {
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}`;
}

export interface LocalToUtcResult {
  utcDate: Date;
  dstAdjusted: boolean;
  dstNote?: string;
}

/**
 * Converts a local wall-clock string (`YYYY-MM-DDTHH:MM` or `YYYY-MM-DDTHH:MM:SS`) in an IANA timezone
 * into an exact UTC Date.
 *
 * DST behavior:
 * - Fall-back (ambiguous repeated hour, e.g. 2026-11-01T01:30 in America/New_York): picks the
 *   FIRST occurrence (standard social-scheduler convention, predictable before fallback repeat).
 * - Spring-forward (non-existent gap hour, e.g. 2026-03-08T02:30 in America/New_York): shifts
 *   forward to the first valid wall-clock moment after the jump (03:30 EDT) and flags `dstAdjusted`.
 */
export function localIsoToUtc(localIso: string, timeZone: string): LocalToUtcResult {
  if (!isValidTimeZone(timeZone)) {
    throw new Error(`Invalid IANA timezone: ${timeZone}`);
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(localIso.trim());
  if (!match) {
    throw new Error(`Invalid local datetime format (expected YYYY-MM-DDTHH:MM): ${localIso}`);
  }
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  const hour = Number.parseInt(match[4], 10);
  const minute = Number.parseInt(match[5], 10);
  const second = match[6] ? Number.parseInt(match[6], 10) : 0;

  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    throw new Error(`Out-of-range local datetime: ${localIso}`);
  }
  const checkDate = new Date(Date.UTC(year, month - 1, day));
  if (
    checkDate.getUTCFullYear() !== year ||
    checkDate.getUTCMonth() !== month - 1 ||
    checkDate.getUTCDate() !== day
  ) {
    throw new Error(`Non-existent calendar date: ${localIso}`);
  }

  const targetUtcMs = Date.UTC(year, month - 1, day, hour, minute, second);

  // Sample offsets 12h before and 12h after to capture any DST transition cleanly.
  const offsetBefore = getTimeZoneOffsetMs(new Date(targetUtcMs - 12 * 3600_000), timeZone);
  const offsetAfter = getTimeZoneOffsetMs(new Date(targetUtcMs + 12 * 3600_000), timeZone);

  const candidates = Array.from(new Set([offsetBefore, offsetAfter]))
    .map((off) => new Date(targetUtcMs - off))
    .sort((a, b) => a.getTime() - b.getTime());

  const exactMatches = candidates.filter((cand) => {
    const lp = utcToLocalParts(cand, timeZone);
    return (
      lp.year === year &&
      lp.month === month &&
      lp.day === day &&
      lp.hour === hour &&
      lp.minute === minute &&
      lp.second === second
    );
  });

  if (exactMatches.length === 1) {
    return { utcDate: exactMatches[0], dstAdjusted: false };
  }
  if (exactMatches.length > 1) {
    // Ambiguous fall-back hour: choose earliest (first occurrence).
    return {
      utcDate: exactMatches[0],
      dstAdjusted: true,
      dstNote: `Ambiguous DST fall-back time in ${timeZone}; scheduled for the first occurrence.`,
    };
  }

  // Non-existent spring-forward gap hour: apply pre-transition offset so time jumps cleanly forward.
  const shifted = new Date(targetUtcMs - offsetBefore);
  const lp = utcToLocalParts(shifted, timeZone);
  return {
    utcDate: shifted,
    dstAdjusted: true,
    dstNote: `Time ${localIso} does not exist due to DST spring-forward in ${timeZone}; adjusted to ${formatLocalIso(lp)}.`,
  };
}

export function monthKeyInTimeZone(utcDate: Date, timeZone: string): string {
  const lp = utcToLocalParts(utcDate, timeZone);
  return `${lp.year}-${pad2(lp.month)}`;
}

export function daysInMonth(year: number, month1Based: number): number {
  return new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
}

export function addDaysToDateStr(dateStr: string, deltaDays: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) throw new Error(`Invalid date string: ${dateStr}`);
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + deltaDays));
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

export function weekdayOfDateStr(dateStr: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) throw new Error(`Invalid date string: ${dateStr}`);
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).getUTCDay();
}
