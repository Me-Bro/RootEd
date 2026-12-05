// R21: which dated sessions a week of the timetable produces. Pure; the service upserts them.
import { planSessions, dayStringsBetween } from '../utils/sessionPlan.js';

const slot = (o) => ({
  _id: 'tt1',
  dayOfWeek: 1, // Monday
  sectionId: 'b1',
  subjectId: 'sub1',
  teacherId: 't1',
  startTime: '10:00',
  endTime: '11:00',
  room: 'R1',
  ...o,
});

describe('dayStringsBetween', () => {
  test('is inclusive of both ends', () => {
    expect(dayStringsBetween('2026-05-11', '2026-05-13')).toEqual([
      '2026-05-11',
      '2026-05-12',
      '2026-05-13',
    ]);
  });
  test('a reversed range is empty', () => {
    expect(dayStringsBetween('2026-05-13', '2026-05-11')).toEqual([]);
  });
});

describe('planSessions', () => {
  // 2026-05-11 is a Monday.
  test('one session per slot per matching weekday in the range', () => {
    const plan = planSessions({
      slots: [slot({}), slot({ _id: 'tt2', dayOfWeek: 3, startTime: '12:00', endTime: '13:00' })],
      from: '2026-05-11',
      to: '2026-05-17',
    });
    expect(plan).toHaveLength(2);
    expect(plan[0]).toMatchObject({ day: '2026-05-11', startTime: '10:00', timetableId: 'tt1' });
    expect(plan[1]).toMatchObject({ day: '2026-05-13', startTime: '12:00', timetableId: 'tt2' });
  });
  test('two weeks give two sessions for a weekly slot', () => {
    const plan = planSessions({ slots: [slot({})], from: '2026-05-11', to: '2026-05-24' });
    expect(plan.map((p) => p.day)).toEqual(['2026-05-11', '2026-05-18']);
  });
  test('days outside the batch dates are skipped', () => {
    const plan = planSessions({
      slots: [slot({})],
      from: '2026-05-11',
      to: '2026-05-24',
      batchDates: { b1: { startDate: '2026-05-15', endDate: null } },
    });
    expect(plan.map((p) => p.day)).toEqual(['2026-05-18']);
    const ended = planSessions({
      slots: [slot({})],
      from: '2026-05-11',
      to: '2026-05-24',
      batchDates: { b1: { startDate: null, endDate: '2026-05-12' } },
    });
    expect(ended.map((p) => p.day)).toEqual(['2026-05-11']);
  });
});
