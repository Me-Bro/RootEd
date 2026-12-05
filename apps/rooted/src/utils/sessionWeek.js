// Pure helpers behind the class-sessions pages (TICKET-012 phase 3).

const addDays = (day, n) => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};

/** Monday-to-Sunday range containing `day` (YYYY-MM-DD). */
export function weekOf(day) {
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  const from = addDays(day, -((dow + 6) % 7));
  return { from, to: addDays(from, 6) };
}

export function shiftWeek(week, n) {
  return { from: addDays(week.from, 7 * n), to: addDays(week.to, 7 * n) };
}

/** Sessions (already sorted by date then time) grouped by their calendar day. */
export function groupByDay(sessions) {
  const groups = [];
  for (const s of sessions) {
    const day = String(s.date).slice(0, 10);
    const last = groups[groups.length - 1];
    if (last?.day === day) last.sessions.push(s);
    else groups.push({ day, sessions: [s] });
  }
  return groups;
}

/** Everyone defaults to present, so only the others are sent. marks: Map(id -> {status, note}). */
export function buildExceptions(marks) {
  return [...marks.entries()]
    .filter(([, m]) => m.status !== 'present')
    .map(([entityId, m]) => ({
      entityId,
      status: m.status,
      ...(m.note ? { note: m.note } : {}),
    }));
}

export function countStatuses(roster, marks) {
  const counts = { present: 0, absent: 0, late: 0, excused: 0 };
  for (const r of roster) counts[marks.get(r.studentId)?.status ?? 'present'] += 1;
  return counts;
}

/** '16:45' -> '04:45 PM'. */
export function clock12(hhmm) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm ?? '');
  if (!m) return '';
  const h = Number(m[1]);
  return `${String(h % 12 === 0 ? 12 : h % 12).padStart(2, '0')}:${m[2]} ${h >= 12 ? 'PM' : 'AM'}`;
}
