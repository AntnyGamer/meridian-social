import test from 'node:test';
import assert from 'node:assert/strict';
import { localIsoToUtc, utcToLocalParts, formatLocalIso } from '../server/timezone.js';
import { computeOccurrencesInWindow } from '../server/recurrence.js';

test('localIsoToUtc handles EST and EDT offsets accurately', () => {
  const winter = localIsoToUtc('2026-01-15T09:00', 'America/New_York');
  assert.equal(winter.utcDate.toISOString(), '2026-01-15T14:00:00.000Z');
  assert.equal(winter.dstAdjusted, false);

  const summer = localIsoToUtc('2026-07-15T09:00', 'America/New_York');
  assert.equal(summer.utcDate.toISOString(), '2026-07-15T13:00:00.000Z');
  assert.equal(summer.dstAdjusted, false);
});

test('localIsoToUtc shifts spring-forward DST gap cleanly forward', () => {
  // 2026-03-08 02:00 jumps to 03:00 EDT in America/New_York
  const gap = localIsoToUtc('2026-03-08T02:30', 'America/New_York');
  assert.equal(gap.dstAdjusted, true);
  assert.ok(gap.dstNote?.includes('spring-forward'));
  const lp = utcToLocalParts(gap.utcDate, 'America/New_York');
  assert.equal(formatLocalIso(lp), '2026-03-08T03:30');
});

test('localIsoToUtc resolves fall-back ambiguous hour to first occurrence', () => {
  // 2026-11-01 01:30 happens twice: EDT (05:30Z) and EST (06:30Z)
  const fold = localIsoToUtc('2026-11-01T01:30', 'America/New_York');
  assert.equal(fold.dstAdjusted, true);
  assert.equal(fold.utcDate.toISOString(), '2026-11-01T05:30:00.000Z');
});

test('Daily recurrence preserves 09:00 local wall-clock across DST transition', () => {
  const occs = computeOccurrencesInWindow(
    {
      frequency: 'daily',
      intervalVal: 1,
      weekdays: [],
      dayOfMonth: null,
      timeOfDay: '09:00',
      timezone: 'America/New_York',
      startsOn: '2026-03-07',
      endsOn: '2026-03-09',
      maxOccurrences: null,
    },
    new Date('2026-03-07T00:00:00Z'),
    new Date('2026-03-10T00:00:00Z')
  );
  assert.equal(occs.length, 3);
  assert.equal(occs[0].utcIso, '2026-03-07T14:00:00.000Z'); // EST (-5)
  assert.equal(occs[1].utcIso, '2026-03-08T13:00:00.000Z'); // EDT (-4)
  assert.equal(occs[2].utcIso, '2026-03-09T13:00:00.000Z'); // EDT (-4)
});

test('Monthly recurrence on day 31 clamps cleanly to February end', () => {
  const occs = computeOccurrencesInWindow(
    {
      frequency: 'monthly',
      intervalVal: 1,
      weekdays: [],
      dayOfMonth: 31,
      timeOfDay: '12:00',
      timezone: 'UTC',
      startsOn: '2026-01-31',
      endsOn: '2026-04-30',
      maxOccurrences: null,
    },
    new Date('2026-01-01T00:00:00Z'),
    new Date('2026-05-01T00:00:00Z')
  );
  assert.deepEqual(
    occs.map((o) => o.localIso),
    ['2026-01-31T12:00', '2026-02-28T12:00', '2026-03-31T12:00', '2026-04-30T12:00']
  );
});
