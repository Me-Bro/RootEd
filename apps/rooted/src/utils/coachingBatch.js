// Helpers for a coaching or tuition batch (a Class with dates, a capacity, a mode and a
// target). Status is derived from the dates, never stored (TICKET-012).

const dayOf = (value) => (value ? String(value).slice(0, 10) : '');

/** `upcoming | running | completed` from the batch dates against `today` (YYYY-MM-DD), or null with no dates. */
export function batchStatus(cls, today) {
  const start = dayOf(cls?.startDate);
  const end = dayOf(cls?.endDate);
  if (!start && !end) return null;
  if (start && today < start) return 'upcoming';
  if (end && today > end) return 'completed';
  return 'running';
}

/** "2026-06-01 – 2027-04-30", one date alone, or an empty string. */
export function formatBatchDates(cls) {
  const start = dayOf(cls?.startDate);
  const end = dayOf(cls?.endDate);
  if (start && end) return `${start} – ${end}`;
  return start || end || '';
}

/** The line under a batch's name where a study center would show its hours. */
export function coachingBatchSubtitle(cls) {
  return cls?.target ?? '';
}

/** The form's strings back to API fields: blanks become null (an edit clears) or are left out (a create). */
export function batchPayload(form, { isEdit }) {
  const empty = isEdit ? null : undefined;
  return {
    startDate: form.startDate || empty,
    endDate: form.endDate || empty,
    capacity: form.capacity === '' || form.capacity == null ? empty : Number(form.capacity),
    mode: form.mode || empty,
    target: form.target?.trim() || empty,
  };
}
