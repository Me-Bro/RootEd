import { AcademicYear } from '../models/AcademicYear.js';
import { Term } from '../models/Term.js';
import { ONGOING_YEAR_NAME, ONGOING_YEAR_SPAN_DAYS } from '@rooted/shared/constants';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A coaching or tuition center has no school year, but subjects, teacher assignments, fee
 * plans and grades all need an academic year and a term to hang from. This gives it one
 * long-running "Ongoing" year holding one "Ongoing" term, so nobody re-creates them each
 * January. Nothing reads their dates for logic.
 *
 * Idempotent, and it never replaces what the owner made: a tenant with a year keeps it (the
 * active one, else the newest) and only gets a term when it has none in that year; a tenant
 * with no year gets both. Returns what it created: `{ year, term }`, each null if untouched.
 */
export async function ensureOngoingYearAndTerm(tenantId, { session } = {}) {
  const opts = session ? { session } : {};
  const created = { year: null, term: null };

  let year = await AcademicYear.findOne({ tenantId, isActive: true }, null, opts).lean();
  year ??= await AcademicYear.findOne({ tenantId }, null, {
    ...opts,
    sort: { createdAt: -1 },
  }).lean();

  if (!year) {
    const start = new Date();
    [year] = await AcademicYear.create(
      [
        {
          tenantId,
          name: ONGOING_YEAR_NAME,
          startDate: start,
          endDate: new Date(start.getTime() + ONGOING_YEAR_SPAN_DAYS * DAY_MS),
          isActive: true,
        },
      ],
      opts
    );
    created.year = year;
  }

  const hasTerm = await Term.exists({ tenantId, academicYearId: year._id }).session(
    session ?? null
  );
  if (!hasTerm) {
    [created.term] = await Term.create(
      [
        {
          tenantId,
          academicYearId: year._id,
          name: ONGOING_YEAR_NAME,
          startDate: year.startDate,
          endDate: year.endDate,
        },
      ],
      opts
    );
  }
  return created;
}
