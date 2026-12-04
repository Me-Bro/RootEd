import { addDaysToDayString } from './dayKey.js';

/** Every YYYY-MM-DD from `from` to `to`, inclusive; empty when `to` is before `from`. */
export function dayStringsBetween(from, to) {
  const days = [];
  for (let d = from; d <= to; d = addDaysToDayString(d, 1)) days.push(d);
  return days;
}

const dayString = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);

/**
 * The dated sessions a range of the weekly timetable produces: one per slot per matching
 * weekday. `batchDates` ({ [sectionId]: { startDate, endDate } }) keeps a batch's lectures
 * inside the dates it runs. Pure; the service upserts the result on the unique key.
 */
export function planSessions({ slots, from, to, batchDates = {} }) {
  const plan = [];
  for (const day of dayStringsBetween(from, to)) {
    const dayOfWeek = new Date(`${day}T00:00:00Z`).getUTCDay();
    for (const slot of slots) {
      if (slot.dayOfWeek !== dayOfWeek) continue;
      const dates = batchDates[String(slot.sectionId)];
      const start = dayString(dates?.startDate);
      const end = dayString(dates?.endDate);
      if ((start && day < start) || (end && day > end)) continue;
      plan.push({
        day,
        sectionId: slot.sectionId,
        subjectId: slot.subjectId,
        teacherId: slot.teacherId,
        startTime: slot.startTime,
        endTime: slot.endTime,
        room: slot.room,
        timetableId: slot._id,
      });
    }
  }
  return plan;
}
