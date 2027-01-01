/**
 * Placement applications now belong to a programme run (TICKET-014, R42). Gives each existing
 * one the latest-starting run that had begun when the student applied. Left unset, for a trainer
 * to choose on /placement, when no run had begun, or when several were in progress that day:
 * runs are not linked to batches, so picking one would be a guess. Idempotent: only
 * applications without a run are read.
 */

import { Tenant } from '../models/Tenant.js';
import { Term } from '../models/Term.js';
import { PlacementApplication } from '../models/PlacementApplication.js';
import { dayStringInTz, utcDayString } from '../utils/dayKey.js';

export function termForApplication(appliedAt, terms, timezone) {
  if (!appliedAt) return null;
  const day = dayStringInTz(appliedAt, timezone);
  const begun = terms.filter((t) => utcDayString(t.startDate) <= day);
  if (begun.filter((t) => utcDayString(t.endDate) >= day).length > 1) return null;
  return begun.reduce((a, b) => (a && a.startDate >= b.startDate ? a : b), null);
}

export async function up() {
  const tenantIds = await PlacementApplication.distinct('tenantId', { termId: null });
  for (const tenantId of tenantIds) {
    const [tenant, terms, applications] = await Promise.all([
      Tenant.findById(tenantId, 'timezone').lean(),
      Term.find({ tenantId }, 'startDate endDate').lean(),
      PlacementApplication.find({ tenantId, termId: null }, 'appliedAt').lean(),
    ]);
    const ops = applications.flatMap((a) => {
      const term = termForApplication(a.appliedAt, terms, tenant?.timezone);
      if (!term) return [];
      const filter = { _id: a._id, tenantId, termId: null };
      return [{ updateOne: { filter, update: { $set: { termId: term._id } } } }];
    });
    if (ops.length) await PlacementApplication.bulkWrite(ops);
  }
}
