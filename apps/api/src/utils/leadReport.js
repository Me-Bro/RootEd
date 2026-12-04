import { LEAD_STAGES } from './leadStages.js';
import { dayStringInTz } from './dayKey.js';

// The funnel report (R47): counts and conversion by stage, source and month. Pure.

const ORDER = ['new', 'contacted', 'demo_scheduled', 'demo_done', 'admitted'];
const rate = (part, whole) => (whole ? part / whole : 0);

// How far down the funnel a lead got. A lost lead got as far as the stage it was lost from
// (unknown for a lost lead with none recorded: it reached `new` and nothing more).
function depth(lead) {
  const stage = lead.stage === 'lost' ? lead.lostFromStage : lead.stage;
  return Math.max(ORDER.indexOf(stage), 0);
}

function group(leads, keyOf, keyName) {
  const groups = new Map();
  for (const lead of leads) {
    const key = keyOf(lead);
    const g = groups.get(key) ?? { [keyName]: key, total: 0, admitted: 0 };
    g.total += 1;
    if (lead.stage === 'admitted') g.admitted += 1;
    groups.set(key, g);
  }
  return [...groups.values()].map((g) => ({ ...g, rate: rate(g.admitted, g.total) }));
}

export function buildFunnelReport(leads, { timezone } = {}) {
  const total = leads.length;
  const admitted = leads.filter((l) => l.stage === 'admitted').length;
  const lost = leads.filter((l) => l.stage === 'lost').length;
  const depths = leads.map(depth);

  const stages = LEAD_STAGES.map((stage) => {
    const count = leads.filter((l) => l.stage === stage).length;
    const at = ORDER.indexOf(stage);
    const reached = at < 0 ? count : depths.filter((d) => d >= at).length;
    return { stage, count, reached, rate: total ? rate(reached, total) : null };
  });

  return {
    total,
    admitted,
    lost,
    conversionRate: total ? admitted / total : null,
    stages,
    bySource: group(leads, (l) => l.source ?? 'other', 'source').sort(
      (a, b) => b.total - a.total || a.source.localeCompare(b.source)
    ),
    byMonth: group(
      leads,
      (l) => dayStringInTz(new Date(l.createdAt), timezone).slice(0, 7),
      'month'
    ).sort((a, b) => a.month.localeCompare(b.month)),
  };
}
