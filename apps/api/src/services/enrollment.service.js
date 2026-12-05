import { randomUUID } from 'node:crypto';
import { Class } from '../models/Class.js';
import { Section } from '../models/Section.js';
import { Enrollment } from '../models/Enrollment.js';
import { AppError } from '../middleware/errorHandler.js';

/**
 * Every enrolment write into a batch with a capacity goes through `withBatchRoom`, so the
 * limit holds however a learner arrives (the enrol route, the student form, an import).
 *
 * The check and the write must be one step, or two admins taking the last seat both pass.
 * MongoDB cannot make "count another collection, then insert" conditional, so the batch
 * (the Class) is held for the length of that step with a short lease, `enrolLockUntil`.
 * The lease expires on its own, so a crashed request cannot lock a batch for good.
 * A batch with no capacity never takes the lock.
 */

const LEASE_MS = 10_000;
const WAIT_MS = 15;
const MAX_WAIT_MS = 5_000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Returns the holder's token: release only works with it.
async function acquire(tenantId, classId) {
  const token = randomUUID();
  const deadline = Date.now() + MAX_WAIT_MS;
  for (;;) {
    const now = new Date();
    const held = await Class.findOneAndUpdate(
      {
        _id: classId,
        tenantId,
        $or: [{ enrolLockUntil: null }, { enrolLockUntil: { $lt: now } }],
      },
      { $set: { enrolLockUntil: new Date(now.getTime() + LEASE_MS), enrolLockToken: token } },
      { projection: '_id', timestamps: false }
    );
    if (held) return token;
    if (Date.now() > deadline) throw new AppError('The batch is busy, try again', 503);
    await sleep(WAIT_MS);
  }
}

// A no-op unless `token` still holds the lease (it may have expired and been taken over).
const release = (tenantId, classId, token) =>
  Class.updateOne(
    { _id: classId, tenantId, enrolLockToken: token },
    { $unset: { enrolLockUntil: '', enrolLockToken: '' } },
    { timestamps: false }
  );

/**
 * Runs `write` (the enrolment write) only if the section's batch has room for `studentId`.
 * A learner already active in the batch needs no new place. `overCapacity` skips the limit
 * (the caller has checked the user may); the result says whether the limit was actually
 * passed, so the caller can audit it.
 *
 * Returns `{ value, exceeded }`. Throws a 409 "Batch is full" when there is no room.
 */
export async function withBatchRoom(tenantId, sectionId, studentId, { overCapacity }, write) {
  const section = await Section.findOne({ _id: sectionId, tenantId }, 'classId').lean();
  const cls = section
    ? await Class.findOne({ _id: section.classId, tenantId }, 'capacity').lean()
    : null;
  if (!cls?.capacity) return { value: await write(), exceeded: false };

  const room = async () => {
    const already = await Enrollment.exists({ tenantId, sectionId, studentId, status: 'active' });
    if (already) return true;
    const taken = await Enrollment.countDocuments({ tenantId, sectionId, status: 'active' });
    return taken < cls.capacity;
  };

  if (overCapacity) {
    const hadRoom = await room();
    return { value: await write(), exceeded: !hadRoom };
  }

  const token = await acquire(tenantId, cls._id);
  try {
    if (!(await room())) throw new AppError('Batch is full', 409);
    return { value: await write(), exceeded: false };
  } finally {
    await release(tenantId, cls._id, token);
  }
}

/**
 * Places a learner in a batch if they have no enrolment row there yet (a completed or
 * dropped row is left as it is). The student form and the import use this.
 */
export async function ensureEnrollment(tenantId, student) {
  if (!student.sectionId) return;
  const key = { tenantId, studentId: student._id, sectionId: student.sectionId };
  if (await Enrollment.exists(key)) return;
  await withBatchRoom(tenantId, student.sectionId, student._id, {}, () =>
    Enrollment.updateOne(
      key,
      { $setOnInsert: { ...key, status: 'active', startDate: new Date() } },
      { upsert: true }
    )
  );
}

/**
 * The pre-flight for a write that creates the student first and enrols them after: refuses
 * before anything is written when the batch is already full.
 */
export async function assertBatchHasRoom(tenantId, sectionId, studentId) {
  const section = await Section.findOne({ _id: sectionId, tenantId }, 'classId').lean();
  const cls = section
    ? await Class.findOne({ _id: section.classId, tenantId }, 'capacity').lean()
    : null;
  if (!cls?.capacity) return;
  // A learner who already holds a place there needs no new one.
  if (
    studentId &&
    (await Enrollment.exists({ tenantId, sectionId, studentId, status: 'active' }))
  ) {
    return;
  }
  const taken = await Enrollment.countDocuments({ tenantId, sectionId, status: 'active' });
  if (taken >= cls.capacity) throw new AppError('Batch is full', 409);
}
