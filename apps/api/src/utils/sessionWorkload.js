// R25: per teacher, the lectures actually held and their hours, split by batch. Cancelled
// and not-yet-held sessions do not count. No money here (TICKET-013 builds on this).

const hoursOf = ({ startTime, endTime }) => {
  const mins = (t) => {
    const [h, m] = t.split(':').map(Number);
    return h * 60 + m;
  };
  return (mins(endTime) - mins(startTime)) / 60;
};
const round = (n) => Math.round(n * 100) / 100;

export function buildWorkload(sessions) {
  const teachers = new Map();
  for (const s of sessions) {
    if (s.status !== 'held') continue;
    const tid = String(s.teacherId);
    const bid = String(s.sectionId);
    const t = teachers.get(tid) ?? { teacherId: tid, held: 0, hours: 0, batches: new Map() };
    const h = hoursOf(s);
    t.held += 1;
    t.hours += h;
    const b = t.batches.get(bid) ?? { sectionId: bid, held: 0, hours: 0 };
    b.held += 1;
    b.hours += h;
    t.batches.set(bid, b);
    teachers.set(tid, t);
  }
  return [...teachers.values()]
    .map((t) => ({
      teacherId: t.teacherId,
      held: t.held,
      hours: round(t.hours),
      byBatch: [...t.batches.values()]
        .map((b) => ({ ...b, hours: round(b.hours) }))
        .sort((a, b) => a.sectionId.localeCompare(b.sectionId)),
    }))
    .sort((a, b) => b.hours - a.hours || a.teacherId.localeCompare(b.teacherId));
}
