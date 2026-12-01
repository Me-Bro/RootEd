// The calendar and seat-availability helpers every Study Center screen leans on: the branches the
// route suites do not reach (default timezone, day roll-over at the start of an IST day, a zone
// with daylight saving, month and leap-year arithmetic; blocked seats, inactive seats, the pool).
import { dayStringInTz, dayKeyInTz, zonedMidnight, addDaysToDayString } from '../utils/dayKey.js';
import {
  attachHolds,
  buildAvailability,
  bulkLabels,
  bySeatLabel,
} from '../utils/seatAvailability.js';

describe('dayKey', () => {
  test('the default timezone is India: the first 5.5 hours of an IST day are still yesterday in UTC', () => {
    const instant = new Date('2026-12-01T20:00:00Z'); // 01:30 on 2 Dec in IST
    expect(dayStringInTz(instant)).toBe('2026-12-02');
    expect(dayStringInTz(instant, 'UTC')).toBe('2026-12-01');
    expect(dayKeyInTz(instant).toISOString()).toBe('2026-12-02T00:00:00.000Z');
  });

  test('midnight of a day is the instant the day begins in that zone', () => {
    expect(zonedMidnight('2026-12-02').toISOString()).toBe('2026-12-01T18:30:00.000Z');
    expect(zonedMidnight('2026-12-02', 'UTC').toISOString()).toBe('2026-12-02T00:00:00.000Z');
  });

  test('midnight is right on a day the clocks change (New York, spring forward 2026-03-08)', () => {
    expect(zonedMidnight('2026-03-08', 'America/New_York').toISOString()).toBe(
      '2026-03-08T05:00:00.000Z'
    );
    // The next midnight is after the change: UTC-4.
    expect(zonedMidnight('2026-03-09', 'America/New_York').toISOString()).toBe(
      '2026-03-09T04:00:00.000Z'
    );
  });

  test('adding days crosses month ends and a leap day', () => {
    expect(addDaysToDayString('2026-01-31', 1)).toBe('2026-02-01');
    expect(addDaysToDayString('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDaysToDayString('2026-02-28', 1)).toBe('2026-03-01');
    expect(addDaysToDayString('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDaysToDayString('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDaysToDayString('2026-06-15', 0)).toBe('2026-06-15');
  });
});

describe('seat availability', () => {
  const names = { s1: 'Asha', s2: 'Ravi', s3: 'Meena' };
  const holderName = (id) => names[id] ?? '?';
  const seats = [
    { _id: 'a2', label: 'A-2', zone: 'Hall' },
    { _id: 'a10', label: 'A-10' },
    { _id: 'a1', label: 'A-1', zone: 'Hall' },
    { _id: 'gone', label: 'A-0', isActive: false },
  ];

  test('labels sort naturally: A-2 before A-10', () => {
    expect(
      seats.map((s) => s.label).sort((a, b) => bySeatLabel({ label: a }, { label: b }))
    ).toEqual(['A-0', 'A-1', 'A-2', 'A-10']);
  });

  test('inactive seats are left out, a seat with no zone has none, free seats are in the pool', () => {
    const out = buildAvailability({
      seats,
      shiftAllocations: [],
      anyAllocations: [],
      holderName,
    });
    expect(out.items.map((i) => i.label)).toEqual(['A-1', 'A-2', 'A-10']);
    expect(out.items.find((i) => i.label === 'A-10').zone).toBeNull();
    expect(out.heldCount).toBe(0);
    expect(out.poolSize).toBe(3);
  });

  test('a hold in the shift shows its holder; a hold in another shift takes the seat out of the pool only', () => {
    const out = buildAvailability({
      seats,
      shiftAllocations: [{ _id: 'h1', seatId: 'a1', studentId: 's1' }],
      anyAllocations: [
        { seatId: 'a1', studentId: 's1' },
        { seatId: 'a2', studentId: 's2' },
      ],
      holderName,
    });
    const byLabel = Object.fromEntries(out.items.map((i) => [i.label, i]));
    expect(byLabel['A-1'].heldBy).toMatchObject({ allocationId: 'h1', name: 'Asha' });
    expect(byLabel['A-2'].heldBy).toBeNull();
    expect(out.heldCount).toBe(1);
    expect(out.poolSize).toBe(1); // only A-10 is held by nobody in any shift
  });

  test('a seat held in an overlapping shift is blocked, naming who and when; the first blocker wins', () => {
    const out = buildAvailability({
      seats,
      shiftAllocations: [],
      anyAllocations: [],
      overlapping: [
        {
          seatId: 'a2',
          studentId: 's2',
          section: { name: 'Evening', startTime: '12:00', endTime: '20:00' },
        },
        { seatId: 'a2', studentId: 's3', section: { name: 'Night' } },
        { seatId: 'a1', studentId: 's3', section: { name: 'Late' } },
      ],
      holderName,
    });
    const byLabel = Object.fromEntries(out.items.map((i) => [i.label, i]));
    expect(byLabel['A-2'].blockedBy).toEqual({
      name: 'Ravi',
      sectionName: 'Evening',
      startTime: '12:00',
      endTime: '20:00',
    });
    // A shift without hours reports nulls rather than undefined.
    expect(byLabel['A-1'].blockedBy).toMatchObject({ sectionName: 'Late', startTime: null });
  });

  test('a seat held in this very shift is never reported as blocked', () => {
    const out = buildAvailability({
      seats,
      shiftAllocations: [{ _id: 'h1', seatId: 'a2', studentId: 's2' }],
      anyAllocations: [{ seatId: 'a2', studentId: 's2' }],
      overlapping: [{ seatId: 'a2', studentId: 's3', section: { name: 'Evening' } }],
      holderName,
    });
    const a2 = out.items.find((i) => i.label === 'A-2');
    expect(a2.heldBy).not.toBeNull();
    expect(a2.blockedBy).toBeNull();
  });

  test('holds on a seat are listed earliest shift first, and a seat nobody holds has none', () => {
    const sections = {
      m: { name: 'Morning', startTime: '06:00', endTime: '14:00' },
      e: { name: 'Evening', startTime: '14:00', endTime: '22:00' },
    };
    const withHolds = attachHolds(
      [{ _id: 'a1' }, { _id: 'a2' }],
      [
        { _id: 'x2', seatId: 'a1', studentId: 's2', sectionId: 'e' },
        { _id: 'x1', seatId: 'a1', studentId: 's1', sectionId: 'm' },
        { _id: 'x3', seatId: 'a1', studentId: 's3', sectionId: 'unknown' },
      ],
      { holderName, sectionOf: (id) => sections[id] }
    );
    expect(withHolds[0].holds.map((h) => h.name)).toEqual(['Meena', 'Asha', 'Ravi']);
    expect(withHolds[0].holds[0]).toMatchObject({ sectionName: null, startTime: null });
    expect(withHolds[1].holds).toEqual([]);
  });

  test('a run of labels starts where asked and defaults to 1', () => {
    expect(bulkLabels({ prefix: 'A-', count: 3 })).toEqual(['A-1', 'A-2', 'A-3']);
    expect(bulkLabels({ prefix: 'B', count: 2, start: 9 })).toEqual(['B9', 'B10']);
    expect(bulkLabels({ count: 2 })).toEqual(['1', '2']);
  });
});
