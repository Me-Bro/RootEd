import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatShiftHours,
  learnersWithoutSeat,
  seatRunLabels,
  seatAddPreview,
  nextSeatNumber,
  seatZones,
  filterSeats,
  seatSummary,
  groupSeatsByZone,
  skippedSummary,
  NO_ZONE,
} from './studyCenter.js';

test('shift hours show both ends, one end, or nothing', () => {
  assert.equal(formatShiftHours('06:00', '14:00'), '06:00–14:00');
  assert.equal(formatShiftHours('06:00', null), '06:00');
  assert.equal(formatShiftHours(undefined, '14:00'), '14:00');
  assert.equal(formatShiftHours(null, null), '');
});

test('learners without a seat leave out those who hold one, ordered by name', () => {
  const students = [
    { _id: 'a', firstName: 'Ravi', lastName: 'Kumar' },
    { _id: 'b', firstName: 'Asha', lastName: 'Rana' },
    { _id: 'c', firstName: 'Meena', lastName: 'Devi' },
  ];
  assert.deepEqual(
    learnersWithoutSeat(students, ['a']).map((s) => s._id),
    ['b', 'c']
  );
  assert.deepEqual(
    learnersWithoutSeat(students, []).map((s) => s._id),
    ['b', 'c', 'a']
  );
});

test('ids are compared as strings', () => {
  const students = [{ _id: 1, firstName: 'A', lastName: 'B' }];
  assert.deepEqual(learnersWithoutSeat(students, ['1']), []);
});

import { canApplyDiscount, sellablePlans, pickableDiscounts } from './studyCenter.js';

test('the owner may offer a discount under every policy', () => {
  for (const policy of ['owner', 'desk', 'staff']) {
    assert.equal(canApplyDiscount(policy, ['tenant:admin']), true);
  }
});

test('owner policy offers nobody else a discount', () => {
  assert.equal(canApplyDiscount('owner', ['fees:write', 'fees:collect']), false);
});

test('desk policy offers it to whoever collects, staff policy to whoever manages fees', () => {
  assert.equal(canApplyDiscount('desk', ['fees:collect']), true);
  assert.equal(canApplyDiscount('desk', ['fees:write']), false);
  assert.equal(canApplyDiscount('staff', ['fees:write']), true);
  assert.equal(canApplyDiscount('staff', ['fees:collect']), false);
  assert.equal(canApplyDiscount('anything', []), false);
});

test('only structures with a plan that are on sale are offered, by name', () => {
  const structures = [
    { name: 'Library', plan: undefined },
    { name: 'Monthly', plan: { kind: 'shift_plan' }, isActive: true },
    { name: 'Day pass', plan: { kind: 'day_pass' } },
    { name: 'Retired', plan: { kind: 'day_pass' }, isActive: false },
  ];
  assert.deepEqual(
    sellablePlans(structures).map((s) => s.name),
    ['Day pass', 'Monthly']
  );
});

test('only everyone-discounts inside their dates are pickable', () => {
  const now = new Date('2026-05-15');
  const discounts = [
    { name: 'B open', applicableTo: 'all' },
    { name: 'A window', applicableTo: 'all', validFrom: '2026-05-01', validTo: '2026-05-31' },
    { name: 'Expired', applicableTo: 'all', validTo: '2026-05-01' },
    { name: 'Future', applicableTo: 'all', validFrom: '2026-06-01' },
    { name: 'One learner', applicableTo: 'student', studentId: 's1' },
    { name: 'Class', applicableTo: 'class' },
  ];
  assert.deepEqual(
    pickableDiscounts(discounts, now).map((d) => d.name),
    ['A window', 'B open']
  );
});

import { splitMinutes, localDayString, localMonthString, daysAgoString } from './studyCenter.js';

test('minutes split into hours and minutes, never negative', () => {
  assert.deepEqual(splitMinutes(290), { hours: 4, minutes: 50 });
  assert.deepEqual(splitMinutes(45), { hours: 0, minutes: 45 });
  assert.deepEqual(splitMinutes(120), { hours: 2, minutes: 0 });
  assert.deepEqual(splitMinutes(0), { hours: 0, minutes: 0 });
  assert.deepEqual(splitMinutes(-5), { hours: 0, minutes: 0 });
  assert.deepEqual(splitMinutes(59.6), { hours: 1, minutes: 0 });
});

test('local day and month strings use the browser clock, zero padded', () => {
  const d = new Date(2026, 4, 5, 23, 30); // 5 May 2026, local
  assert.equal(localDayString(d), '2026-05-05');
  assert.equal(localMonthString(d), '2026-05');
});

test('days ago crosses month and year ends', () => {
  assert.equal(daysAgoString(29, new Date(2026, 4, 20)), '2026-04-21');
  assert.equal(daysAgoString(1, new Date(2026, 0, 1)), '2025-12-31');
  assert.equal(daysAgoString(0, new Date(2026, 4, 20)), '2026-05-20');
});

import { apiError } from './studyCenter.js';

test('apiError prefers a field message, then the server message, then the fallback', () => {
  const withDetails = {
    response: { data: { error: 'Validation error', details: { phone: ['Enter a valid mobile'] } } },
  };
  assert.equal(apiError(withDetails, 'fallback'), 'Enter a valid mobile');
  assert.equal(
    apiError({ response: { data: { error: 'Seat is taken' } } }, 'fallback'),
    'Seat is taken'
  );
  assert.equal(apiError({ response: { data: { details: {} } } }, 'fallback'), 'fallback');
  assert.equal(apiError(new Error('network'), 'fallback'), 'fallback');
  assert.equal(apiError(undefined, 'fallback'), 'fallback');
});

const seatList = [
  { label: 'A-1', zone: 'Silent', isActive: true },
  { label: 'A-2', zone: 'Silent', isActive: false },
  { label: 'B-7', isActive: true },
];

test('a run of seats is prefix plus number, empty for a bad count', () => {
  assert.deepEqual(seatRunLabels({ prefix: ' A- ', count: '3', start: '4' }), [
    'A-4',
    'A-5',
    'A-6',
  ]);
  assert.deepEqual(seatRunLabels({ count: 2 }), ['1', '2']);
  assert.deepEqual(seatRunLabels({ prefix: 'A-', count: '' }), []);
  assert.deepEqual(seatRunLabels({ prefix: 'A-', count: 0 }), []);
});

test('the add preview counts labels that already exist, ignoring case', () => {
  const p = seatAddPreview(['a-1', 'A-3'], seatList);
  assert.deepEqual(p.existing, ['a-1']);
  assert.equal(p.created, 1);
});

test('the next number continues past the highest one with that prefix', () => {
  assert.equal(nextSeatNumber(seatList, 'A-'), 3);
  assert.equal(nextSeatNumber(seatList, 'B-'), 8);
  assert.equal(nextSeatNumber(seatList, 'C-'), 1);
  assert.equal(nextSeatNumber([{ label: 'A-1x' }], 'A-'), 1);
});

test('zones are distinct and sorted', () => {
  assert.deepEqual(seatZones([...seatList, { label: 'C', zone: 'Alcove' }]), ['Alcove', 'Silent']);
});

test('seats filter by search, zone and status together', () => {
  assert.equal(filterSeats(seatList, { search: 'silent' }).length, 2);
  assert.equal(filterSeats(seatList, { zone: NO_ZONE }).length, 1);
  assert.equal(filterSeats(seatList, { zone: 'Silent', status: 'inactive' })[0].label, 'A-2');
  assert.equal(filterSeats(seatList, { status: 'active' }).length, 2);
  assert.equal(filterSeats(seatList).length, 3);
});

const held = (name) => [{ name, sectionName: 'Morning' }];
const withHolds = [
  { label: 'A-1', zone: 'Silent', isActive: true, holds: held('Asha') },
  { label: 'A-2', zone: 'Silent', isActive: true, holds: [] },
  { label: 'A-3', zone: 'Silent', isActive: false, holds: [] },
  { label: 'B-1', isActive: true, holds: [] },
];

test('seats filter to the held or the free ones among those in use', () => {
  assert.deepEqual(
    filterSeats(withHolds, { status: 'held' }).map((s) => s.label),
    ['A-1']
  );
  assert.deepEqual(
    filterSeats(withHolds, { status: 'free' }).map((s) => s.label),
    ['A-2', 'B-1']
  );
  // Without holds loaded nothing counts as held.
  assert.equal(filterSeats(seatList, { status: 'held' }).length, 0);
});

test('the summary counts held and free among in-use seats only', () => {
  assert.deepEqual(seatSummary(withHolds), { total: 4, active: 3, outOfUse: 1, held: 1, free: 2 });
  assert.deepEqual(seatSummary([]), { total: 0, active: 0, outOfUse: 0, held: 0, free: 0 });
});

test('seats group by zone with the unzoned ones last', () => {
  const groups = groupSeatsByZone([
    { label: 'B-1' },
    { label: 'A-1', zone: 'Silent' },
    { label: 'C-1', zone: 'Alcove' },
    { label: 'A-2', zone: 'Silent' },
  ]);
  assert.deepEqual(
    groups.map((g) => [g.zone, g.seats.map((s) => s.label)]),
    [
      ['Alcove', ['C-1']],
      ['Silent', ['A-1', 'A-2']],
      [null, ['B-1']],
    ]
  );
});

test('skipped seats are split by reason', () => {
  assert.deepEqual(
    skippedSummary([
      { label: 'A-1', reason: 'held' },
      { label: 'A-2', reason: 'used' },
      { label: 'A-3', reason: 'held' },
      { label: null, reason: 'notFound' },
    ]),
    { held: ['A-1', 'A-3'], used: ['A-2'], missing: 1 }
  );
  assert.deepEqual(skippedSummary(), { held: [], used: [], missing: 0 });
});
