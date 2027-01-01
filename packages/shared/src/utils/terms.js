const dayOf = (value) => new Date(value).toISOString().slice(0, 10);

/**
 * The programme run to open by default: the one in progress, else the latest one that has
 * started, else the next to start. `today` is the caller's own calendar day, YYYY-MM-DD.
 */
export function currentTerm(terms, today) {
  const byStart = [...terms].sort((a, b) => dayOf(a.startDate).localeCompare(dayOf(b.startDate)));
  const started = byStart.filter((t) => dayOf(t.startDate) <= today);
  return started.filter((t) => dayOf(t.endDate) >= today).at(-1) ?? started.at(-1) ?? byStart[0];
}
