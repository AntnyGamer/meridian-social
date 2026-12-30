import {
  addDaysToDateStr,
  daysInMonth,
  formatLocalDate,
  localIsoToUtc,
  utcToLocalParts,
  weekdayOfDateStr,
} from './timezone.js';

export type RecurrenceFrequency = 'daily' | 'weekly' | 'monthly' | 'custom_days';

export interface RecurrenceRuleInput {
  frequency: RecurrenceFrequency;
  intervalVal: number;
  weekdays: number[]; // 0=Sun..6=Sat (used for 'weekly')
  dayOfMonth: number | null; // 1..31 (used for 'monthly'; clamped to month's last day)
  timeOfDay: string; // 'HH:MM'
  timezone: string; // IANA tz
  startsOn: string; // 'YYYY-MM-DD'
  endsOn: string | null; // 'YYYY-MM-DD' inclusive
  maxOccurrences: number | null;
}

export interface GeneratedOccurrence {
  occurrenceKey: string; // 'YYYY-MM-DDTHH:MM' in rule timezone (unique per rule!)
  localIso: string;
  utcIso: string;
  dstAdjusted: boolean;
  dstNote?: string;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function parseDateParts(dateStr: string): { year: number; month: number; day: number } {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!m) throw new Error(`Invalid date string: ${dateStr}`);
  return {
    year: Number.parseInt(m[1], 10),
    month: Number.parseInt(m[2], 10),
    day: Number.parseInt(m[3], 10),
  };
}

/**
 * Generates upcoming wall-clock occurrences between `windowStartUtc` and `windowEndUtc`
 * while preserving the user's local `timeOfDay` across Daylight Saving Time transitions!
 * For example, a 09:00 America/New_York post stays at 09:00 EST AND 09:00 EDT.
 */
export function computeOccurrencesInWindow(
  rule: RecurrenceRuleInput,
  windowStartUtc: Date,
  windowEndUtc: Date,
  alreadyGeneratedCount = 0,
  safetyMax = 500
): GeneratedOccurrence[] {
  const timeMatch = /^(\d{2}):(\d{2})$/.exec(rule.timeOfDay);
  if (!timeMatch) throw new Error(`Invalid timeOfDay: ${rule.timeOfDay}`);
  const hour = Number.parseInt(timeMatch[1], 10);
  const minute = Number.parseInt(timeMatch[2], 10);
  if (hour > 23 || minute > 59) throw new Error(`Out-of-range timeOfDay: ${rule.timeOfDay}`);

  const interval = Math.max(1, Math.floor(rule.intervalVal || 1));
  const results: GeneratedOccurrence[] = [];

  const startLocalDate = rule.startsOn;
  const startParts = parseDateParts(startLocalDate);
  const endWindowLocal = formatLocalDate(utcToLocalParts(windowEndUtc, rule.timezone));
  const endBoundDate =
    rule.endsOn && rule.endsOn < endWindowLocal ? rule.endsOn : endWindowLocal;

  if (startLocalDate > endBoundDate) return results;

  const remainingAllowed =
    rule.maxOccurrences !== null && rule.maxOccurrences > 0
      ? Math.max(0, rule.maxOccurrences - alreadyGeneratedCount)
      : safetyMax;
  const limit = Math.min(safetyMax, remainingAllowed);
  if (limit <= 0) return results;

  const pushCandidateDate = (dateStr: string): boolean => {
    if (dateStr < startLocalDate || dateStr > endBoundDate) return false;
    const localIso = `${dateStr}T${pad2(hour)}:${pad2(minute)}`;
    const conv = localIsoToUtc(localIso, rule.timezone);
    const ms = conv.utcDate.getTime();
    if (ms < windowStartUtc.getTime() || ms > windowEndUtc.getTime()) return false;
    results.push({
      occurrenceKey: localIso,
      localIso,
      utcIso: conv.utcDate.toISOString(),
      dstAdjusted: conv.dstAdjusted,
      dstNote: conv.dstNote,
    });
    return true;
  };

  if (rule.frequency === 'daily' || rule.frequency === 'custom_days') {
    let cursor = startLocalDate;
    let guard = 0;
    while (cursor <= endBoundDate && results.length < limit && guard++ < 5000) {
      pushCandidateDate(cursor);
      cursor = addDaysToDateStr(cursor, interval);
    }
  } else if (rule.frequency === 'weekly') {
    const allowedDays =
      rule.weekdays && rule.weekdays.length > 0
        ? Array.from(new Set(rule.weekdays.filter((d) => d >= 0 && d <= 6))).sort()
        : [weekdayOfDateStr(startLocalDate)];

    // Anchor weeks to the Sunday of startsOn's week.
    const startWeekday = weekdayOfDateStr(startLocalDate);
    let weekStart = addDaysToDateStr(startLocalDate, -startWeekday);
    let guard = 0;
    while (weekStart <= endBoundDate && results.length < limit && guard++ < 1000) {
      for (const wd of allowedDays) {
        const cand = addDaysToDateStr(weekStart, wd);
        if (cand < startLocalDate || cand > endBoundDate) continue;
        pushCandidateDate(cand);
        if (results.length >= limit) break;
      }
      weekStart = addDaysToDateStr(weekStart, 7 * interval);
    }
  } else if (rule.frequency === 'monthly') {
    const targetDay = Math.max(1, Math.min(31, rule.dayOfMonth ?? startParts.day));
    let y = startParts.year;
    let m = startParts.month;
    let guard = 0;
    while (guard++ < 240 && results.length < limit) {
      const clampedDay = Math.min(targetDay, daysInMonth(y, m));
      const cand = `${y}-${pad2(m)}-${pad2(clampedDay)}`;
      if (cand > endBoundDate) break;
      pushCandidateDate(cand);
      m += interval;
      while (m > 12) {
        m -= 12;
        y += 1;
      }
    }
  }

  return results;
}
