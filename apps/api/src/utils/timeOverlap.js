// A coaching timetable slot has times, not periods. These are the pure rules behind the
// timetable guard (TICKET-012 R19).

const minutes = (hhmm) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

/** Half-open ranges: 10:00-11:00 and 11:00-12:00 touch but do not overlap. */
export function timesOverlap(aStart, aEnd, bStart, bEnd) {
  return minutes(aStart) < minutes(bEnd) && minutes(bStart) < minutes(aEnd);
}

/**
 * Which resource an overlapping slot collides on: 'teacher', 'section' (the batch) or
 * 'room', or null. `existing` are the year's slots; only the same day is compared. A
 * blank room never collides. `excludeId` is the slot being edited.
 */
export function findSlotOverlap(existing, entry, { excludeId } = {}) {
  const same = (a, b) => String(a) === String(b);
  for (const slot of existing) {
    if (excludeId && same(slot._id, excludeId)) continue;
    if (slot.dayOfWeek !== entry.dayOfWeek) continue;
    if (!timesOverlap(slot.startTime, slot.endTime, entry.startTime, entry.endTime)) continue;
    if (same(slot.teacherId, entry.teacherId)) return 'teacher';
    if (same(slot.sectionId, entry.sectionId)) return 'section';
    if (entry.room && slot.room && same(slot.room, entry.room)) return 'room';
  }
  return null;
}

export const OVERLAP_MESSAGES = {
  teacher: 'Teacher already has a class that overlaps this time',
  section: 'This batch already has a class that overlaps this time',
  room: 'Room already booked for an overlapping time',
};

/**
 * The period number of a coaching slot: minutes since midnight, plus one so it is
 * positive. Derived, never typed. The unique indexes on (section | teacher | room, day,
 * period) then reject exactly an identical start, which the overlap guard has already
 * refused, and a teacher who takes two batches never collides across them (an ordinal
 * per batch would give both a 1). Editing a slot never renumbers its neighbours.
 */
export function periodNumberForStart(startTime) {
  return minutes(startTime) + 1;
}
