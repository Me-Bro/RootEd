import mongoose from 'mongoose';
import { AppError } from '../middleware/errorHandler.js';
import { Class } from '../models/Class.js';
import { ClassSession } from '../models/ClassSession.js';
import { Enrollment } from '../models/Enrollment.js';
import { Lead } from '../models/Lead.js';
import { Section } from '../models/Section.js';
import { Student } from '../models/Student.js';
import { createStudentNumbered } from './counter.service.js';
import { assertBatchHasRoom, withBatchRoom } from './enrollment.service.js';
import { cancelSession, createSession } from './classSession.service.js';
import { assignFeesToStudents } from './fee.service.js';
import { checkNewPlanStartDay, findAssignableStructure, setCyclePlan } from './feePlan.service.js';
import { dayKeyInTz, dayStringInTz } from '../utils/dayKey.js';
import { buildFunnelReport } from '../utils/leadReport.js';
import { followUpQueue, isOpenStage, stageChangeError } from '../utils/leadStages.js';
import { logger } from '../utils/logger.js';

// The enquiry funnel of a coaching or tuition center (TICKET-012 phase 6). Every function takes
// the tenant id and puts it in every query; routes/leads.js is the only caller.

const dayKey = (day) => new Date(`${day}T00:00:00Z`);
const system = (text, by) => ({ text, kind: 'system', by, at: new Date() });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function loadLead(tenantId, id) {
  if (!mongoose.isValidObjectId(id)) throw new AppError('Lead not found', 404);
  const lead = await Lead.findOne({ _id: id, tenantId });
  if (!lead) throw new AppError('Lead not found', 404);
  return lead;
}

async function assertBatch(tenantId, batchId) {
  const klass = await Class.findOne({ _id: batchId, tenantId }, 'name').lean();
  if (!klass) throw new AppError('Batch not found', 404);
  return klass;
}

/** The one section a coaching or tuition batch keeps (services/batch.service.js). */
async function sectionOfBatch(tenantId, batchId) {
  const section = await Section.findOne({ classId: batchId, tenantId }, '_id').lean();
  if (!section) throw new AppError('That batch has no group to enrol into', 422);
  return section;
}

/** Adds `batchName` to each lead (a plain object) from its Class. */
export async function withBatchNames(tenantId, leads) {
  const ids = [...new Set(leads.map((l) => l.batchId && String(l.batchId)).filter(Boolean))];
  if (!ids.length) return leads;
  const classes = await Class.find({ tenantId, _id: { $in: ids } }, 'name').lean();
  const names = new Map(classes.map((c) => [String(c._id), c.name]));
  return leads.map((l) => (l.batchId ? { ...l, batchName: names.get(String(l.batchId)) } : l));
}

const toUpdate = (fields) => {
  const $set = {};
  const $unset = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value === null || value === undefined) $unset[key] = '';
    else $set[key] = value;
  }
  return {
    ...(Object.keys($set).length ? { $set } : {}),
    ...(Object.keys($unset).length ? { $unset } : {}),
  };
};

// ── Create, read, edit ────────────────────────────────────────────────────────

/**
 * A number that already has an open lead returns that lead (flagged), like a returning
 * walk-in, instead of a second one. The partial unique index settles a race.
 */
export async function createLead({ tenantId, input, createdBy }) {
  if (input.batchId) await assertBatch(tenantId, input.batchId);
  const open = () => Lead.findOne({ tenantId, phone: input.phone, isOpen: true }).lean();

  const existing = await open();
  if (existing) return { lead: existing, duplicate: true };

  try {
    const lead = await Lead.create({
      tenantId,
      ...input,
      nextFollowUpAt: input.nextFollowUpAt ? dayKey(input.nextFollowUpAt) : undefined,
      createdBy,
    });
    return { lead: lead.toObject(), duplicate: false };
  } catch (err) {
    if (err.code === 11000) {
      const winner = await open();
      if (winner) return { lead: winner, duplicate: true };
    }
    throw err;
  }
}

export async function updateLead({ tenantId, id, input }) {
  const lead = await loadLead(tenantId, id);
  if (input.batchId) await assertBatch(tenantId, input.batchId);
  const fields = { ...input };
  if (fields.nextFollowUpAt) fields.nextFollowUpAt = dayKey(fields.nextFollowUpAt);
  try {
    const updated = await Lead.findOneAndUpdate({ _id: lead._id, tenantId }, toUpdate(fields), {
      new: true,
    });
    return { before: lead.toObject(), after: updated.toObject() };
  } catch (err) {
    if (err.code === 11000) throw new AppError('Another open lead already has this phone', 409);
    throw err;
  }
}

export async function listLeads({ tenantId, stage, q }) {
  const filter = { tenantId };
  if (stage) filter.stage = stage;
  if (q) {
    const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.$or = [{ name: new RegExp(escaped, 'i') }, { phone: new RegExp(escaped) }];
  }
  const leads = await Lead.find(filter, '-notes').sort({ createdAt: -1 }).limit(500).lean();
  return withBatchNames(tenantId, leads);
}

export async function addNote({ tenantId, id, text, nextFollowUpAt, by }) {
  const lead = await loadLead(tenantId, id);
  const update = { $push: { notes: { text, kind: 'note', by, at: new Date() } } };
  if (nextFollowUpAt) update.$set = { nextFollowUpAt: dayKey(nextFollowUpAt) };
  else if (nextFollowUpAt === null) update.$unset = { nextFollowUpAt: '' };
  const updated = await Lead.findOneAndUpdate({ _id: lead._id, tenantId }, update, { new: true });
  return updated.toObject();
}

// ── Stages ────────────────────────────────────────────────────────────────────

export async function changeStage({ tenantId, id, stage, reason, by }) {
  const lead = await loadLead(tenantId, id);
  const problem = stageChangeError(lead.stage, stage, { reason });
  if (problem) throw new AppError(problem, 409);

  let update;
  if (stage === 'lost') {
    update = {
      $set: { stage, isOpen: false, lostReason: reason.trim(), lostFromStage: lead.stage },
      $push: { notes: system(`Marked lost: ${reason.trim()}`, by) },
    };
  } else if (lead.stage === 'lost') {
    update = {
      $set: { stage, isOpen: true },
      $unset: { lostReason: '', lostFromStage: '' },
      $push: { notes: system('Reopened', by) },
    };
  } else {
    update = {
      $set: { stage },
      $push: { notes: system(`Moved to ${stage.replaceAll('_', ' ')}`, by) },
    };
  }

  try {
    // Conditional on the stage we validated, so two moves at once cannot both apply.
    const updated = await Lead.findOneAndUpdate(
      { _id: lead._id, tenantId, stage: lead.stage },
      update,
      { new: true }
    );
    if (!updated) throw new AppError('The lead was changed by someone else, reload it', 409);
    return { before: lead.toObject(), after: updated.toObject() };
  } catch (err) {
    if (err.code === 11000) {
      throw new AppError(
        'Another open lead already has this phone, so this one cannot reopen',
        409
      );
    }
    throw err;
  }
}

// ── Demo class ────────────────────────────────────────────────────────────────

/**
 * Schedules a demo: a ClassSession of kind 'demo' in the lead's batch, linked on the lead, which
 * moves to demo_scheduled. A previous scheduled demo is cancelled (a reschedule). If the lead
 * cannot take the link after the session exists, the session is removed again.
 */
export async function scheduleDemo({ tenantId, id, input, by }) {
  const lead = await loadLead(tenantId, id);
  if (!isOpenStage(lead.stage) || lead.stage === 'demo_done') {
    throw new AppError(
      `A demo cannot be scheduled for a lead that is ${lead.stage.replaceAll('_', ' ')}`,
      409
    );
  }
  const batchId = input.batchId ?? lead.batchId;
  if (!batchId) throw new AppError('Choose the batch the demo is for', 422);
  await assertBatch(tenantId, batchId);
  const section = await sectionOfBatch(tenantId, batchId);

  const sessionInput = { ...input };
  delete sessionInput.batchId;
  const session = await createSession({
    tenantId,
    createdBy: by,
    ...sessionInput,
    sectionId: section._id,
    kind: 'demo',
  });

  const previousId = lead.demoSessionId;
  let updated;
  try {
    updated = await Lead.findOneAndUpdate(
      { _id: lead._id, tenantId, stage: lead.stage },
      {
        $set: { stage: 'demo_scheduled', demoSessionId: session._id, batchId },
        $push: { notes: system(`Demo scheduled for ${input.date} ${input.startTime}`, by) },
      },
      { new: true }
    );
  } catch (err) {
    await ClassSession.deleteOne({ _id: session._id, tenantId });
    throw err;
  }
  if (!updated) {
    await ClassSession.deleteOne({ _id: session._id, tenantId });
    throw new AppError('The lead was changed by someone else, reload it', 409);
  }

  if (previousId) {
    // A held or already cancelled demo is history; only a scheduled one is replaced.
    await cancelSession({
      tenantId,
      id: previousId,
      reason: 'Rescheduled',
      cancelledBy: by,
    }).catch(() => {});
  }
  return { lead: updated.toObject(), session: session.toObject() };
}

// ── Follow-ups and report ─────────────────────────────────────────────────────

export async function followUps({ tenant }) {
  const today = dayStringInTz(new Date(), tenant.timezone);
  const due = await Lead.find(
    {
      tenantId: tenant._id,
      isOpen: true,
      nextFollowUpAt: { $lte: dayKeyInTz(new Date(), tenant.timezone) },
    },
    '-notes'
  ).lean();
  const queue = followUpQueue(due, today);
  return {
    today,
    leads: await withBatchNames(tenant._id, queue),
    count: queue.length,
    overdueCount: queue.filter((l) => l.overdue).length,
  };
}

export async function funnelReport({ tenant, from, to }) {
  const filter = { tenantId: tenant._id };
  if (from || to) {
    filter.createdAt = {};
    if (from) filter.createdAt.$gte = dayKey(from);
    if (to) filter.createdAt.$lt = new Date(dayKey(to).getTime() + 86_400_000);
  }
  const leads = await Lead.find(filter, 'stage source createdAt lostFromStage').lean();
  return buildFunnelReport(leads, { timezone: tenant.timezone });
}

// ── Erase ─────────────────────────────────────────────────────────────────────

/** Clears what identifies the enquirer; the row and its stage stay for the funnel counts. */
export async function eraseLeadContact({ tenantId, id }) {
  const lead = await loadLead(tenantId, id);
  const updated = await Lead.findOneAndUpdate(
    { _id: lead._id, tenantId },
    {
      $set: { name: 'Erased', notes: [] },
      $unset: { phone: '', parentName: '', interest: '', lostReason: '' },
    },
    { new: true }
  );
  return { before: lead.toObject(), after: updated.toObject() };
}

// ── Admit ─────────────────────────────────────────────────────────────────────

const LOCK_MS = 30_000;
const WAIT_MS = 25;
const MAX_WAIT_MS = 8_000;

const splitName = (name) => {
  const [first, ...rest] = name.trim().split(/\s+/);
  return { firstName: first, lastName: rest.join(' ') || '-' };
};

/**
 * Takes the lead's admit lock, or returns the student the lead already has. Two requests at
 * once: one takes the lock, the other waits for it to finish and gets that student back (or
 * takes over if the first one failed and released).
 */
async function acquireAdmit(tenantId, leadId) {
  const deadline = Date.now() + MAX_WAIT_MS;
  for (;;) {
    const lead = await loadLead(tenantId, leadId);
    if (lead.studentId) return { admitted: lead };
    if (lead.stage === 'lost') {
      throw new AppError('This lead is lost. Reopen it before admitting.', 409);
    }
    const now = new Date();
    const held = await Lead.findOneAndUpdate(
      {
        _id: leadId,
        tenantId,
        isOpen: true,
        studentId: { $exists: false },
        $or: [{ admitLockUntil: { $exists: false } }, { admitLockUntil: { $lt: now } }],
      },
      { $set: { admitLockUntil: new Date(now.getTime() + LOCK_MS) } },
      { new: true }
    );
    if (held) return { lead: held };
    if (Date.now() > deadline) throw new AppError('This lead is being admitted, try again', 503);
    await sleep(WAIT_MS);
  }
}

/**
 * Admits a lead: the student (auto admission number, phone and parent copied), the enrolment
 * through the capacity-checked enrol service, and optionally a fee assignment, then marks the
 * lead admitted. Idempotent: a lead that has a student returns it (`created: false`).
 *
 * Not one database transaction: the enrol step holds a lease on the batch (enrollment.service.js)
 * that a transaction cannot span, and a transaction needs a replica set the test servers do
 * not run. Instead every write is ordered so a failure can be undone: the full-batch check runs
 * before anything is written, and any failure after the student exists removes the student and
 * the enrolment again, leaving the lead as it was. The fee assignment is last and, like the
 * student form, never loses the admission: its failure is reported as `feeError`.
 */
export async function admitLead({ tenant, id, input, actorId }) {
  const tenantId = tenant._id;
  const taken = await acquireAdmit(tenantId, id);
  if (taken.admitted) {
    const student = await Student.findOne({ _id: taken.admitted.studentId, tenantId }).lean();
    return { lead: taken.admitted.toObject(), student, created: false };
  }

  const lead = taken.lead;
  let student;
  let enrolled = false;
  try {
    const batchId = input.batchId ?? lead.batchId;
    if (!batchId) throw new AppError('Choose the batch to enrol the learner into', 422);
    await assertBatch(tenantId, batchId);
    const section = await sectionOfBatch(tenantId, batchId);

    // Checked before the student exists, so a bad structure never leaves a half-made record.
    let structure = null;
    if (input.feeStructureId) {
      structure = await findAssignableStructure(tenantId, input.feeStructureId);
      if (!structure) throw new AppError('Fee structure not found', 404);
      if (structure.cycle && input.feeStructureStartDate) {
        checkNewPlanStartDay({ tenant, startDay: input.feeStructureStartDate });
      }
    }

    // Refused before anything is written, so a full batch leaves no student behind.
    await assertBatchHasRoom(tenantId, section._id);

    // A crashed earlier attempt may have left its student: pick it up rather than mint a second.
    student = await Student.findOne({ tenantId, leadId: lead._id });
    if (!student) {
      const named = splitName(lead.name);
      const fields = {
        firstName: input.firstName ?? named.firstName,
        lastName: input.lastName ?? named.lastName,
        sectionId: section._id,
        leadId: lead._id,
        status: 'active',
        admissionDate: new Date(),
        ...(lead.phone ? { phone: lead.phone } : {}),
        ...(lead.parentName
          ? {
              parentContacts: [
                {
                  name: lead.parentName,
                  relation: 'Parent',
                  isPrimary: true,
                  ...(lead.phone ? { phone: lead.phone } : {}),
                },
              ],
            }
          : {}),
      };
      student = await createStudentNumbered(tenantId, fields, true);
    }

    await withBatchRoom(tenantId, section._id, student._id, {}, () =>
      Enrollment.updateOne(
        { tenantId, studentId: student._id, sectionId: section._id },
        {
          $setOnInsert: {
            status: 'active',
            startDate: new Date(),
            enrolledBy: actorId,
            notes: 'Admitted from an enquiry',
          },
        },
        { upsert: true }
      )
    );
    enrolled = true;

    const updated = await Lead.findOneAndUpdate(
      { _id: lead._id, tenantId },
      {
        $set: {
          stage: 'admitted',
          isOpen: false,
          studentId: student._id,
          batchId,
          admittedAt: new Date(),
        },
        $unset: { admitLockUntil: '' },
        $push: { notes: system('Admitted', actorId) },
      },
      { new: true }
    );

    const out = { lead: updated.toObject(), student: student.toObject(), created: true, section };
    if (structure) {
      try {
        if (structure.cycle) {
          await setCyclePlan({
            tenant,
            studentId: student._id,
            structure,
            startDay: input.feeStructureStartDate,
          });
        } else {
          await assignFeesToStudents({
            studentIds: [student._id],
            feeStructureId: structure._id,
            tenantId,
          });
        }
      } catch (err) {
        logger.warn({ err, studentId: student._id }, 'fee structure could not be assigned');
        out.feeError = 'the fee structure could not be assigned';
      }
    }
    return out;
  } catch (err) {
    // Undo what this attempt wrote. The student goes only if nothing but this attempt placed
    // them anywhere, and only while the lead has not been linked to them.
    if (student) {
      const linked = await Lead.exists({ _id: lead._id, tenantId, studentId: student._id });
      if (!linked) {
        if (enrolled) {
          await Enrollment.deleteOne({ tenantId, studentId: student._id });
        }
        if (!(await Enrollment.exists({ tenantId, studentId: student._id }))) {
          await Student.deleteOne({ _id: student._id, tenantId });
        }
      }
    }
    throw err;
  } finally {
    await Lead.updateOne({ _id: lead._id, tenantId }, { $unset: { admitLockUntil: '' } });
  }
}
