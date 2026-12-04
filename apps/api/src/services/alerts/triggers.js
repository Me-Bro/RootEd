import { hasFeature } from '@rooted/shared/utils';
import { Subject } from '../../models/Subject.js';
import { Student } from '../../models/Student.js';
import { TestResult } from '../../models/TestResult.js';
import { alertKey } from '../../utils/alertRules.js';
import { computeTestStats } from '../../utils/testRanking.js';
import { logger } from '../../utils/logger.js';
import { enqueueAlert } from './index.js';

// The hooks that raise parent alerts from the places where the events happen (TICKET-012
// phase 5). Each is fire-and-forget: it returns at once, does its work in the background and
// can never throw, so the attendance save or the publish that called it is already answered
// and cannot fail because of an alert (EH6). `alertsSettled()` lets tests (and a graceful
// shutdown) wait for the work in flight.

const inFlight = new Set();

function background(work) {
  const promise = work.catch((err) => logger.warn({ err }, 'Alert hook failed'));
  inFlight.add(promise);
  promise.finally(() => inFlight.delete(promise));
}

export const alertsSettled = () => Promise.all([...inFlight]);

const dayOf = (date) => new Date(date).toISOString().slice(0, 10);

async function absenceAlerts({ tenant, session, absentees }) {
  if (!absentees?.length) return;
  const subject = await Subject.findOne(
    { _id: session.subjectId, tenantId: tenant._id },
    'name'
  ).lean();
  const payload = {
    date: dayOf(session.date),
    startTime: session.startTime,
    subjectName: subject?.name,
  };
  for (const studentId of absentees) {
    await enqueueAlert({
      tenant,
      studentId,
      kind: 'absence',
      payload,
      // One per lecture and learner: saving the same session again alerts nobody twice.
      dedupeKey: alertKey('absence', { sessionId: session._id, studentId }),
    });
  }
}

/** After a session's attendance is saved: one absence alert per absent learner (R36). */
export function alertAbsentees(args) {
  background(absenceAlerts(args));
}

async function resultAlerts({ tenant, test }) {
  const rows = await TestResult.find({ tenantId: tenant._id, testId: test._id }).lean();
  const sat = rows.filter((r) => !r.absent && r.total != null);
  if (!sat.length) return;

  // A learner withdrawn from the centre is not told about a result.
  const active = new Set(
    (
      await Student.find(
        { tenantId: tenant._id, _id: { $in: sat.map((r) => r.studentId) }, status: 'active' },
        '_id'
      ).lean()
    ).map((s) => String(s._id))
  );

  // Rank and percentile exist only under the coaching profile (EH8, R29).
  const ranking = hasFeature(tenant, 'ranking');
  const stats = ranking ? computeTestStats({ sections: test.sections, results: rows }) : null;
  const rankOf = new Map((stats?.rows ?? []).map((r) => [String(r.studentId), r]));
  const maxTotal = test.sections.reduce((sum, s) => sum + s.maxMarks, 0);

  for (const row of sat) {
    const studentId = String(row.studentId);
    if (!active.has(studentId)) continue;
    const mine = rankOf.get(studentId);
    await enqueueAlert({
      tenant,
      studentId,
      kind: 'result',
      payload: {
        title: test.title,
        date: dayOf(test.date),
        total: row.total,
        maxTotal,
        ...(ranking && mine ? { rank: mine.rank, percentile: mine.percentile } : {}),
      },
      // A publish after an unpublish has a new publishedAt, so it alerts again (R37).
      dedupeKey: alertKey('result', { testId: test._id, studentId, publishedAt: test.publishedAt }),
    });
  }
}

/** After a test is published: one result alert per learner who sat it (R37). */
export function alertTestPublished(args) {
  background(resultAlerts(args));
}
