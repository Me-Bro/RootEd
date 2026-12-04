import { LEAD_STAGES } from '@rooted/shared/schemas';

// Stage rules of the enquiry funnel (TICKET-012 phase 6). Pure: the routes and the queue read
// these, nothing here touches the database.

export { LEAD_STAGES };
const OPEN_STAGES = ['new', 'contacted', 'demo_scheduled', 'demo_done'];

export const isOpenStage = (stage) => OPEN_STAGES.includes(stage);

/**
 * Why a stage change is refused, or null when it is allowed.
 *   new -> contacted -> demo_scheduled -> demo_done: forward only (a step may be skipped).
 *   any open stage -> lost, with a reason.
 *   admitted is terminal and is only ever set by admitting (POST /leads/:id/admit).
 *   lost can reopen to contacted, and nowhere else.
 */
export function stageChangeError(from, to, { reason } = {}) {
  if (from === 'admitted') return 'This lead is already admitted';
  if (from === 'lost') {
    return to === 'contacted' ? null : 'A lost lead can only be reopened to contacted';
  }
  if (to === 'admitted') return 'Admit the lead to enrol them; the stage cannot be set by hand';
  if (to === 'lost') {
    return String(reason ?? '').trim() ? null : 'A reason is required to mark a lead lost';
  }
  if (from === to) return 'The lead is already at that stage';
  if (OPEN_STAGES.indexOf(to) < OPEN_STAGES.indexOf(from)) {
    return `A lead cannot move back from ${from} to ${to}`;
  }
  return null;
}

const dayOf = (date) => new Date(date).toISOString().slice(0, 10);

/**
 * Open leads due today or earlier (`today` is the centre's YYYY-MM-DD), oldest first. Follow-up
 * days are stored as UTC midnight of the centre's day, so comparing day strings is exact.
 */
export function followUpQueue(leads, today) {
  return leads
    .filter((l) => isOpenStage(l.stage) && l.nextFollowUpAt && dayOf(l.nextFollowUpAt) <= today)
    .map((l) => ({ ...l, overdue: dayOf(l.nextFollowUpAt) < today }))
    .sort(
      (a, b) =>
        dayOf(a.nextFollowUpAt).localeCompare(dayOf(b.nextFollowUpAt)) ||
        String(a.name).localeCompare(String(b.name))
    );
}
