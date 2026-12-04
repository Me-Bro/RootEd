import { addDaysToDayString } from './dayKey.js';

// The monthly progress note of a tuition learner (TICKET-012 R40, OQ5): attendance %, the
// latest test of the month and that test's remark. Pure: the service loads one learner's own
// rows and passes them in, so nothing here can reach another learner's data.

const PRESENT = new Set(['present', 'late']);
const dayOf = (date) => new Date(date).toISOString().slice(0, 10);

/** 'YYYY-MM' of the month before the month a centre day falls in. */
export function previousMonth(dayString) {
  const first = `${dayString.slice(0, 7)}-01`;
  return addDaysToDayString(first, -1).slice(0, 7);
}

/** [from, to) as centre day strings: the month's first day and the next month's first day. */
export function monthBounds(month) {
  const from = `${month}-01`;
  // 31 days after the 1st always lands in the next month; snap back to its 1st.
  const to = `${addDaysToDayString(from, 31).slice(0, 7)}-01`;
  return { from, to };
}

/**
 * @param {{ month: string, records: {date, status}[], tests: { title, date, maxTotal,
 *   result: { absent, total, remark? } }[] }} input records are the learner's attendance
 *   records (one per lecture); tests are published tests with the learner's own result.
 * attendancePct counts present or late lectures over every recorded lecture (the lecture-level
 * rule of phase 4). `null`, never 0, when nothing was measured.
 */
export function buildMonthlyProgress({ month, records, tests }) {
  const { from, to } = monthBounds(month);
  const inMonth = (date) => {
    const d = dayOf(date);
    return d >= from && d < to;
  };

  const lectures = records.filter((r) => inMonth(r.date));
  const attended = lectures.filter((r) => PRESENT.has(r.status)).length;
  const attendancePct = lectures.length ? Math.round((attended / lectures.length) * 100) : null;

  const sat = tests
    .filter((t) => inMonth(t.date) && t.result && !t.result.absent && t.result.total != null)
    .sort((a, b) => dayOf(a.date).localeCompare(dayOf(b.date)));
  const latest = sat.at(-1);

  return {
    month,
    attendancePct,
    latestTest: latest
      ? { title: latest.title, total: latest.result.total, maxTotal: latest.maxTotal }
      : null,
    remark: latest?.result.remark || null,
  };
}
