// TICKET-012 phase 5 (R40): the monthly progress note of a tuition learner, as a pure builder.
// Attendance uses the lecture-level rule recorded in phase 4: present or late lectures over
// every recorded lecture (excused counts as not attended), so two lectures one day count twice.
import { buildMonthlyProgress, monthBounds, previousMonth } from '../utils/monthlyProgress.js';

const day = (s) => new Date(`${s}T00:00:00Z`);
const rec = (date, status) => ({ date: day(date), status });
const sat = (title, date, total, maxTotal, remark) => ({
  title,
  date: day(date),
  maxTotal,
  result: { absent: false, total, remark },
});

describe('months', () => {
  test('previousMonth names the month before a centre day', () => {
    expect(previousMonth('2026-03-01')).toBe('2026-02');
    expect(previousMonth('2026-01-01')).toBe('2025-12');
    expect(previousMonth('2026-03-17')).toBe('2026-02');
  });

  test('monthBounds is half open', () => {
    expect(monthBounds('2026-02')).toEqual({ from: '2026-02-01', to: '2026-03-01' });
    expect(monthBounds('2025-12')).toEqual({ from: '2025-12-01', to: '2026-01-01' });
  });
});

describe('buildMonthlyProgress', () => {
  test('attendance %, the latest test of the month and its remark', () => {
    const out = buildMonthlyProgress({
      month: '2026-02',
      records: [
        rec('2026-02-02', 'present'),
        rec('2026-02-02', 'absent'), // a second lecture the same day counts on its own
        rec('2026-02-03', 'late'),
        rec('2026-02-04', 'present'),
      ],
      tests: [
        sat('Unit 3', '2026-02-05', 10, 25, 'old remark'),
        sat('Unit 4', '2026-02-20', 18, 25, 'Needs to revise fractions'),
      ],
    });
    expect(out).toEqual({
      month: '2026-02',
      attendancePct: 75,
      latestTest: { title: 'Unit 4', total: 18, maxTotal: 25 },
      remark: 'Needs to revise fractions',
    });
  });

  test('records outside the month are ignored', () => {
    const out = buildMonthlyProgress({
      month: '2026-02',
      records: [
        rec('2026-01-31', 'absent'),
        rec('2026-02-10', 'present'),
        rec('2026-03-01', 'absent'),
      ],
      tests: [],
    });
    expect(out.attendancePct).toBe(100);
  });

  test('excused is not attended', () => {
    const out = buildMonthlyProgress({
      month: '2026-02',
      records: [rec('2026-02-02', 'present'), rec('2026-02-03', 'excused')],
      tests: [],
    });
    expect(out.attendancePct).toBe(50);
  });

  test('an empty month is null, never zero', () => {
    expect(buildMonthlyProgress({ month: '2026-02', records: [], tests: [] })).toEqual({
      month: '2026-02',
      attendancePct: null,
      latestTest: null,
      remark: null,
    });
  });

  test('an absent result or a test outside the month is not the latest test', () => {
    const out = buildMonthlyProgress({
      month: '2026-02',
      records: [],
      tests: [
        {
          title: 'Missed',
          date: day('2026-02-25'),
          maxTotal: 25,
          result: { absent: true, total: null },
        },
        sat('January test', '2026-01-28', 20, 25, 'last month'),
        sat('Unit 3', '2026-02-05', 10, 25),
      ],
    });
    expect(out.latestTest).toEqual({ title: 'Unit 3', total: 10, maxTotal: 25 });
    expect(out.remark).toBeNull();
  });

  test('the remark is the latest test own remark and nobody else text appears', () => {
    const out = buildMonthlyProgress({
      month: '2026-02',
      records: [],
      tests: [sat('Unit 3', '2026-02-05', 10, 25, 'good effort')],
    });
    expect(Object.keys(out).sort()).toEqual(['attendancePct', 'latestTest', 'month', 'remark']);
    expect(Object.keys(out.latestTest).sort()).toEqual(['maxTotal', 'title', 'total']);
  });
});
