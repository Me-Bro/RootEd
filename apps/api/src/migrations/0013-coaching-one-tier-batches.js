/**
 * A coaching or tuition center has one tier, the Batch (TICKET-012). Until now it kept the
 * school's two: a class holding sections. This makes every existing batch a class with
 * exactly one mirrored section, splitting a class that held several sections into one batch
 * per section ("<class> - <section>"), and gives each center the "Ongoing" academic year and
 * term that subjects, teachers and fee plans need.
 *
 * Section ids never change, so enrolments, timetable slots, attendance and grades keep
 * pointing at the right group, and a batch split off a class keeps its dates and capacity.
 * Study centers, schools and colleges are untouched. Idempotent: a tenant already in shape
 * makes no writes.
 */

import { Tenant } from '../models/Tenant.js';
import { normalizeBatches } from '../services/batch.service.js';
import { ensureOngoingYearAndTerm } from '../services/ongoingTerm.service.js';

export async function up() {
  const tenants = await Tenant.find({ orgType: 'coaching_tuition_center' }, '_id').lean();
  for (const { _id: tenantId } of tenants) {
    await normalizeBatches(tenantId, { qualifyNames: true });
    await ensureOngoingYearAndTerm(tenantId);
  }
}
