import { LEAD_STAGES } from '@rooted/shared/schemas';

// Pure helpers for the enquiry funnel pages (TICKET-012 phase 6). The server owns every rule
// (utils/leadStages in the API); this only decides what to offer, so a button is never shown
// for a move the server would refuse.

export const LEAD_STAGE_ORDER = LEAD_STAGES;

/** The six stages in funnel order, each with its leads (empty stages included). */
export function groupLeadsByStage(leads = []) {
  return LEAD_STAGE_ORDER.map((stage) => ({
    stage,
    leads: leads.filter((l) => l.stage === stage),
  }));
}

// What can be done to a lead at each stage. 'demo' is scheduling (or rescheduling) the demo or
// trial class; 'admit' enrols the learner.
const ACTIONS = {
  new: ['contacted', 'demo', 'admit', 'lost'],
  contacted: ['demo', 'admit', 'lost'],
  demo_scheduled: ['demoDone', 'demo', 'admit', 'lost'],
  demo_done: ['admit', 'lost'],
  admitted: [],
  lost: ['reopen'],
};

export const leadActions = (stage) => ACTIONS[stage] ?? [];

/** A coaching center runs demo classes; a tuition center runs trial classes. */
export const demoTerm = (profile) => (profile === 'tuition' ? 'trial' : 'demo');
