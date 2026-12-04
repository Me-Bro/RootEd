// R19: a coaching slot has times, not periods. Touching edges are fine, any overlap of one
// teacher, batch or room on a day is not, and the period number is derived from the start
// time so the unique (section|teacher|room, day, period) indexes keep working.
import { timesOverlap, findSlotOverlap, periodNumberForStart } from '../utils/timeOverlap.js';

const slot = (o) => ({
  _id: 'x',
  dayOfWeek: 1,
  sectionId: 's1',
  teacherId: 't1',
  room: 'R1',
  startTime: '10:00',
  endTime: '11:00',
  ...o,
});

describe('timesOverlap', () => {
  test('touching edges are allowed', () => {
    expect(timesOverlap('10:00', '11:00', '11:00', '12:00')).toBe(false);
    expect(timesOverlap('11:00', '12:00', '10:00', '11:00')).toBe(false);
  });
  test('partial, contained and identical ranges overlap', () => {
    expect(timesOverlap('10:00', '11:00', '10:30', '11:30')).toBe(true);
    expect(timesOverlap('10:00', '12:00', '10:30', '11:00')).toBe(true);
    expect(timesOverlap('10:00', '11:00', '10:00', '11:00')).toBe(true);
  });
});

describe('findSlotOverlap', () => {
  const entry = slot({ startTime: '10:30', endTime: '11:30', _id: undefined });

  test('same teacher overlapping on the same day is reported as teacher', () => {
    const existing = [slot({ sectionId: 's2', room: 'R2' })];
    expect(findSlotOverlap(existing, entry)).toBe('teacher');
  });
  test('same section overlapping is reported as section', () => {
    const existing = [slot({ teacherId: 't2', room: 'R2' })];
    expect(findSlotOverlap(existing, entry)).toBe('section');
  });
  test('same room overlapping is reported as room', () => {
    const existing = [slot({ teacherId: 't2', sectionId: 's2' })];
    expect(findSlotOverlap(existing, entry)).toBe('room');
  });
  test('a blank room never conflicts with another blank room', () => {
    const existing = [slot({ teacherId: 't2', sectionId: 's2', room: undefined })];
    expect(findSlotOverlap(existing, { ...entry, room: undefined })).toBe(null);
  });
  test('a different day is fine', () => {
    expect(findSlotOverlap([slot({ dayOfWeek: 2 })], entry)).toBe(null);
  });
  test('back-to-back lectures are fine', () => {
    const next = { ...entry, startTime: '11:00', endTime: '12:00' };
    expect(findSlotOverlap([slot()], next)).toBe(null);
  });
  test('the slot being edited does not clash with itself', () => {
    expect(findSlotOverlap([slot({ _id: 'me' })], entry, { excludeId: 'me' })).toBe(null);
    expect(findSlotOverlap([slot({ _id: 'me' })], entry)).toBe('teacher');
  });
  test('ids compare as strings', () => {
    const existing = [slot({ teacherId: { toString: () => 't1' } })];
    expect(findSlotOverlap(existing, entry)).toBe('teacher');
  });
});

describe('periodNumberForStart', () => {
  test('is positive, increases with the start time, and equal only for equal starts', () => {
    const a = periodNumberForStart('00:00');
    const b = periodNumberForStart('09:05');
    const c = periodNumberForStart('09:06');
    expect(a).toBeGreaterThan(0);
    expect(b).toBeGreaterThan(a);
    expect(c).toBe(b + 1);
    expect(periodNumberForStart('09:05')).toBe(b);
  });
  test('two non-overlapping slots of one teacher never share a number', () => {
    const starts = ['06:00', '07:30', '09:00', '10:15', '23:30'];
    const numbers = starts.map(periodNumberForStart);
    expect(new Set(numbers).size).toBe(starts.length);
  });
});
