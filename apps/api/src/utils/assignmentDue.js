import { dayStringInTz, utcDayString } from './dayKey.js';

// The one rule for "after the due date", so a score and a "Late" label never disagree. The due
// date is a calendar day (stored as UTC midnight) and the work is due until that day ends in
// the college's own timezone. Pure: the caller supplies the instant.
export const isPastDue = (dueDate, instant, timezone) =>
  dayStringInTz(instant, timezone) > utcDayString(dueDate);
