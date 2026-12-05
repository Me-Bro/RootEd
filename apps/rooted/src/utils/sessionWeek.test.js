import test from 'node:test';
import assert from 'node:assert/strict';
import {
  weekOf,
  shiftWeek,
  groupByDay,
  buildExceptions,
  countStatuses,
  clock12,
} from './sessionWeek.js';

test('weekOf gives Monday to Sunday for any day in the week', () => {
  // 2026-05-13 is a Wednesday.
  assert.deepEqual(weekOf('2026-05-13'), { from: '2026-05-11', to: '2026-05-17' });
  assert.deepEqual(weekOf('2026-05-11'), { from: '2026-05-11', to: '2026-05-17' });
  assert.deepEqual(weekOf('2026-05-17'), { from: '2026-05-11', to: '2026-05-17' });
});

test('shiftWeek moves whole weeks across month and year ends', () => {
  assert.deepEqual(shiftWeek({ from: '2026-05-11', to: '2026-05-17' }, 1), {
    from: '2026-05-18',
    to: '2026-05-24',
  });
  assert.deepEqual(shiftWeek({ from: '2026-12-28', to: '2027-01-03' }, 1), {
    from: '2027-01-04',
    to: '2027-01-10',
  });
  assert.deepEqual(shiftWeek({ from: '2026-05-11', to: '2026-05-17' }, -2).from, '2026-04-27');
});

test('groupByDay keeps the order and groups by the calendar day', () => {
  const rows = [
    { _id: 'a', date: '2026-05-11T00:00:00.000Z', startTime: '10:00' },
    { _id: 'b', date: '2026-05-11T00:00:00.000Z', startTime: '11:00' },
    { _id: 'c', date: '2026-05-13T00:00:00.000Z', startTime: '10:00' },
  ];
  const groups = groupByDay(rows);
  assert.deepEqual(
    groups.map((g) => [g.day, g.sessions.map((s) => s._id)]),
    [
      ['2026-05-11', ['a', 'b']],
      ['2026-05-13', ['c']],
    ]
  );
});

test('buildExceptions sends only who was not present', () => {
  const marks = new Map([
    ['s1', { status: 'absent' }],
    ['s2', { status: 'present' }],
    ['s3', { status: 'late', note: '10:15' }],
  ]);
  assert.deepEqual(buildExceptions(marks), [
    { entityId: 's1', status: 'absent' },
    { entityId: 's3', status: 'late', note: '10:15' },
  ]);
  assert.deepEqual(buildExceptions(new Map()), []);
});

test('countStatuses counts everyone not marked as present', () => {
  const roster = [
    { studentId: 's1' },
    { studentId: 's2' },
    { studentId: 's3' },
    { studentId: 's4' },
  ];
  const marks = new Map([
    ['s1', { status: 'absent' }],
    ['s3', { status: 'late' }],
  ]);
  assert.deepEqual(countStatuses(roster, marks), { present: 2, absent: 1, late: 1, excused: 0 });
});

test('clock12 shows a 24-hour time on a 12-hour clock', () => {
  assert.equal(clock12('09:05'), '09:05 AM');
  assert.equal(clock12('00:30'), '12:30 AM');
  assert.equal(clock12('12:00'), '12:00 PM');
  assert.equal(clock12('16:45'), '04:45 PM');
  assert.equal(clock12(''), '');
});
