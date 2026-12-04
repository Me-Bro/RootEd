import { AppError } from '../middleware/errorHandler.js';
import { AcademicYear } from '../models/AcademicYear.js';
import { AttendanceRecord } from '../models/AttendanceRecord.js';
import { Class } from '../models/Class.js';
import { ClassSession } from '../models/ClassSession.js';
import { Enrollment } from '../models/Enrollment.js';
import { Section } from '../models/Section.js';
import { StaffMember } from '../models/StaffMember.js';
import { Student } from '../models/Student.js';
import { Subject } from '../models/Subject.js';
import { TenantMembership } from '../models/TenantMembership.js';
import { Timetable } from '../models/Timetable.js';
import { User } from '../models/User.js';
import { planSessions } from '../utils/sessionPlan.js';
import { buildWorkload } from '../utils/sessionWorkload.js';

// Dated lectures of a coaching/tuition batch (TICKET-012 phase 3). Every function takes the
// tenant id and puts it in every query; routes/sessions.js is the only caller.

const dayKey = (day) => new Date(`${day}T00:00:00Z`);
const userName = (u) =>
  [u?.firstName, u?.lastName].filter(Boolean).join(' ') || u?.username || 'Unknown';

/**
 * Creates the sessions a range of the weekly timetable implies. Idempotent: it upserts on
 * the unique key with $setOnInsert, so a rerun creates nothing and never touches a session
 * that was cancelled, edited or already held (EH2).
 */
export async function generateSessions({ tenantId, from, to, sectionId, createdBy }) {
  const year = await AcademicYear.findOne({ tenantId, isActive: true }, '_id').lean();
  if (!year) throw new AppError('There is no active academic year to take the timetable from', 422);

  const slots = await Timetable.find({
    tenantId,
    academicYearId: year._id,
    ...(sectionId ? { sectionId } : {}),
  }).lean();

  const sections = await Section.find(
    { tenantId, _id: { $in: [...new Set(slots.map((s) => String(s.sectionId)))] } },
    'classId'
  ).lean();
  const classes = await Class.find(
    { tenantId, _id: { $in: sections.map((s) => s.classId) } },
    'startDate endDate mode'
  ).lean();
  const classById = new Map(classes.map((c) => [String(c._id), c]));
  const batchDates = {};
  const modeBySection = {};
  for (const section of sections) {
    const klass = classById.get(String(section.classId));
    batchDates[String(section._id)] = { startDate: klass?.startDate, endDate: klass?.endDate };
    modeBySection[String(section._id)] = klass?.mode;
  }

  const plan = planSessions({ slots, from, to, batchDates });
  if (!plan.length) return { created: 0, existing: 0, total: 0 };

  const result = await ClassSession.bulkWrite(
    plan.map((p) => ({
      updateOne: {
        filter: {
          tenantId,
          sectionId: p.sectionId,
          subjectId: p.subjectId,
          date: dayKey(p.day),
          startTime: p.startTime,
        },
        update: {
          $setOnInsert: {
            endTime: p.endTime,
            teacherId: p.teacherId,
            kind: 'regular',
            status: 'scheduled',
            timetableId: p.timetableId,
            ...(p.room ? { room: p.room } : {}),
            ...(modeBySection[String(p.sectionId)]
              ? { mode: modeBySection[String(p.sectionId)] }
              : {}),
            createdBy,
          },
        },
        upsert: true,
      },
    }))
  );
  const created = result.upsertedCount ?? 0;
  return { created, existing: plan.length - created, total: plan.length };
}

/** A one-off lecture: a demo class or a makeup. */
export async function createSession({ tenantId, createdBy, ...input }) {
  const [section, subject, member] = await Promise.all([
    Section.findOne({ _id: input.sectionId, tenantId }, '_id').lean(),
    Subject.findOne({ _id: input.subjectId, tenantId }, '_id').lean(),
    TenantMembership.findOne({ tenantId, userId: input.teacherId, status: 'active' }, '_id').lean(),
  ]);
  if (!section) throw new AppError('Batch not found', 404);
  if (!subject) throw new AppError('Subject not found', 404);
  if (!member) throw new AppError('That teacher does not belong to this organization', 422);

  try {
    return await ClassSession.create({
      tenantId,
      ...input,
      date: dayKey(input.date),
      createdBy,
    });
  } catch (err) {
    if (err.code === 11000) {
      throw new AppError('This batch already has that subject at that time on that day', 409);
    }
    throw err;
  }
}

export async function cancelSession({ tenantId, id, reason, cancelledBy }) {
  const session = await ClassSession.findOneAndUpdate(
    { _id: id, tenantId, status: 'scheduled' },
    { $set: { status: 'cancelled', cancelReason: reason, cancelledAt: new Date(), cancelledBy } },
    { new: true }
  );
  if (session) return session;
  const current = await ClassSession.findOne({ _id: id, tenantId }, 'status').lean();
  if (!current) throw new AppError('Session not found', 404);
  throw new AppError(
    current.status === 'held'
      ? 'This lecture was already held and cannot be cancelled'
      : 'This lecture is already cancelled',
    409
  );
}

/** Names for a list of sessions: subject, batch (the class) and teacher. */
export async function decorateSessions(tenantId, sessions) {
  const ids = (key) => [...new Set(sessions.map((s) => String(s[key])))];
  const [subjects, sections, teachers, staff] = await Promise.all([
    Subject.find({ tenantId, _id: { $in: ids('subjectId') } }, 'name').lean(),
    Section.find({ tenantId, _id: { $in: ids('sectionId') } }, 'classId name').lean(),
    User.find({ _id: { $in: ids('teacherId') } }, 'firstName lastName username').lean(),
    // A teacher's display name lives on the staff record; the login is the fallback.
    StaffMember.find(
      { tenantId, userId: { $in: ids('teacherId') } },
      'firstName lastName userId'
    ).lean(),
  ]);
  const classes = await Class.find(
    { tenantId, _id: { $in: sections.map((s) => s.classId) } },
    'name'
  ).lean();
  const subjectName = new Map(subjects.map((s) => [String(s._id), s.name]));
  const className = new Map(classes.map((c) => [String(c._id), c.name]));
  const batchName = new Map(
    sections.map((s) => [String(s._id), className.get(String(s.classId)) ?? s.name])
  );
  const teacherName = new Map(teachers.map((t) => [String(t._id), userName(t)]));
  for (const member of staff) teacherName.set(String(member.userId), userName(member));
  return sessions.map((s) => ({
    ...(s.toObject?.() ?? s),
    subjectName: subjectName.get(String(s.subjectId)) ?? null,
    batchName: batchName.get(String(s.sectionId)) ?? null,
    teacherName: teacherName.get(String(s.teacherId)) ?? null,
  }));
}

export async function listSessions({ tenantId, from, to, sectionId, teacherId, status }) {
  const sessions = await ClassSession.find({
    tenantId,
    date: { $gte: dayKey(from), $lte: dayKey(to) },
    ...(sectionId ? { sectionId } : {}),
    ...(teacherId ? { teacherId } : {}),
    ...(status ? { status } : {}),
  })
    .sort({ date: 1, startTime: 1 })
    .limit(2000)
    .lean();
  return decorateSessions(tenantId, sessions);
}

/** Active learners of the batch: an active enrolment of an active student. */
async function activeRoster(tenantId, sectionId) {
  const enrollments = await Enrollment.find(
    { tenantId, sectionId, status: 'active' },
    'studentId'
  ).lean();
  const students = await Student.find(
    { tenantId, _id: { $in: enrollments.map((e) => e.studentId) }, status: 'active' },
    'firstName lastName admissionNo'
  )
    .sort({ firstName: 1, lastName: 1 })
    .lean();
  return students;
}

/** One session with its roster and whatever attendance is already saved. */
export async function getSessionWithRoster({ tenantId, id }) {
  const session = await ClassSession.findOne({ _id: id, tenantId }).lean();
  if (!session) throw new AppError('Session not found', 404);
  const [[decorated], roster, records] = await Promise.all([
    decorateSessions(tenantId, [session]),
    activeRoster(tenantId, session.sectionId),
    AttendanceRecord.find({ tenantId, sessionId: session._id }, 'entityId status note').lean(),
  ]);
  const byStudent = new Map(records.map((r) => [String(r.entityId), r]));
  return {
    session: decorated,
    roster: roster.map((s) => ({
      studentId: String(s._id),
      firstName: s.firstName,
      lastName: s.lastName,
      admissionNo: s.admissionNo,
      status: byStudent.get(String(s._id))?.status ?? null,
      note: byStudent.get(String(s._id))?.note ?? null,
    })),
  };
}

/**
 * One save marks a whole session: every roster learner is written as present unless the
 * caller names an exception, and the session becomes held. A cancelled session is refused
 * (EH3). Records are keyed on the session, so a second lecture of the same subject on the
 * same day keeps its own (AC9). The return value lists the absentees so a later alert hook
 * (phase 5) can hang off this one function.
 */
export async function markSessionAttendance({ tenantId, id, exceptions, topic, markedBy }) {
  const session = await ClassSession.findOne({ _id: id, tenantId }).lean();
  if (!session) throw new AppError('Session not found', 404);
  if (session.status === 'cancelled') {
    throw new AppError('This lecture was cancelled, so its attendance cannot be marked', 422);
  }

  const roster = await activeRoster(tenantId, session.sectionId);
  const onRoster = new Set(roster.map((s) => String(s._id)));
  const exceptionOf = new Map();
  for (const e of exceptions) {
    if (!onRoster.has(String(e.entityId))) {
      throw new AppError('Someone in this list is not an active learner of this batch', 422);
    }
    exceptionOf.set(String(e.entityId), e);
  }

  // Claim the session before writing: a cancel that lands between the read and here wins.
  const claimed = await ClassSession.findOneAndUpdate(
    { _id: id, tenantId, status: { $ne: 'cancelled' } },
    { $set: { status: 'held', heldAt: new Date(), ...(topic ? { topic } : {}) } },
    { new: true }
  );
  if (!claimed) {
    throw new AppError('This lecture was cancelled, so its attendance cannot be marked', 422);
  }

  const counts = { present: 0, absent: 0, late: 0, excused: 0 };
  const absentees = [];
  const ops = roster.map((student) => {
    const exception = exceptionOf.get(String(student._id));
    const status = exception?.status ?? 'present';
    counts[status] += 1;
    if (status === 'absent') absentees.push(String(student._id));
    return {
      updateOne: {
        filter: {
          tenantId,
          date: session.date,
          entityType: 'student',
          entityId: student._id,
          subjectId: session.subjectId,
          sessionId: session._id,
        },
        update: {
          $set: {
            sectionId: session.sectionId,
            status,
            markedBy,
            note: exception?.note ?? null,
          },
        },
        upsert: true,
      },
    };
  });
  if (ops.length) await AttendanceRecord.bulkWrite(ops);

  return { session: claimed, saved: ops.length, counts, absentees };
}

/** Lectures a learner was absent from (or excused from), newest first, for recovery. */
export async function missedSessions({ tenantId, studentId }) {
  const records = await AttendanceRecord.find({
    tenantId,
    entityType: 'student',
    entityId: studentId,
    sessionId: { $type: 'objectId' },
    status: { $in: ['absent', 'excused'] },
  })
    .sort({ date: -1 })
    .limit(200)
    .lean();
  if (!records.length) return [];
  const sessions = await ClassSession.find({
    tenantId,
    _id: { $in: records.map((r) => r.sessionId) },
    status: { $ne: 'cancelled' },
  }).lean();
  const decorated = new Map(
    (await decorateSessions(tenantId, sessions)).map((s) => [String(s._id), s])
  );
  return records
    .filter((r) => decorated.has(String(r.sessionId)))
    .map((r) => {
      const s = decorated.get(String(r.sessionId));
      return {
        sessionId: String(s._id),
        date: s.date,
        startTime: s.startTime,
        endTime: s.endTime,
        subjectName: s.subjectName,
        batchName: s.batchName,
        teacherName: s.teacherName,
        topic: s.topic ?? null,
        status: r.status,
      };
    });
}

/** R25. `teacherId` narrows the report to one teacher (a caller who may not read staff). */
export async function sessionWorkload({ tenantId, month, teacherId }) {
  const [y, m] = month.split('-').map(Number);
  const from = new Date(Date.UTC(y, m - 1, 1));
  const to = new Date(Date.UTC(y, m, 0));
  const sessions = await ClassSession.find({
    tenantId,
    status: 'held',
    date: { $gte: from, $lte: to },
    ...(teacherId ? { teacherId } : {}),
  }).lean();
  const rows = buildWorkload(sessions);
  if (!rows.length) return { month, teachers: [] };

  const decorated = await decorateSessions(tenantId, sessions);
  const teacherName = new Map(decorated.map((s) => [String(s.teacherId), s.teacherName]));
  const batchName = new Map(decorated.map((s) => [String(s.sectionId), s.batchName]));
  return {
    month,
    teachers: rows.map((r) => ({
      ...r,
      teacherName: teacherName.get(r.teacherId) ?? null,
      byBatch: r.byBatch.map((b) => ({ ...b, batchName: batchName.get(b.sectionId) ?? null })),
    })),
  };
}

// What a learner may see of a lecture. A whitelist: no teacher id, no roster, no record ids.
const learnerView = (s, attendance) => ({
  id: String(s._id),
  date: s.date,
  startTime: s.startTime,
  endTime: s.endTime,
  subjectName: s.subjectName,
  batchName: s.batchName,
  teacherName: s.teacherName,
  topic: s.topic ?? null,
  kind: s.kind,
  status: s.status,
  room: s.room ?? null,
  mode: s.mode ?? null,
  cancelReason: s.status === 'cancelled' ? (s.cancelReason ?? null) : null,
  ...(attendance ? { attendance } : {}),
});

/** R26: upcoming lectures of the learner's active batches, and the ones they attended. */
export async function learnerSessions({ tenantId, studentId, today }) {
  const enrollments = await Enrollment.find(
    { tenantId, studentId, status: 'active' },
    'sectionId'
  ).lean();
  const sectionIds = enrollments.map((e) => e.sectionId);

  const [upcoming, records] = await Promise.all([
    sectionIds.length
      ? ClassSession.find({
          tenantId,
          sectionId: { $in: sectionIds },
          date: { $gte: dayKey(today) },
          status: { $in: ['scheduled', 'cancelled'] },
        })
          .sort({ date: 1, startTime: 1 })
          .limit(60)
          .lean()
      : [],
    AttendanceRecord.find({
      tenantId,
      entityType: 'student',
      entityId: studentId,
      sessionId: { $type: 'objectId' },
      status: { $in: ['present', 'late'] },
    })
      .sort({ date: -1 })
      .limit(60)
      .lean(),
  ]);
  const attendedSessions = records.length
    ? await ClassSession.find({ tenantId, _id: { $in: records.map((r) => r.sessionId) } }).lean()
    : [];
  const sessionById = new Map(
    (await decorateSessions(tenantId, attendedSessions)).map((s) => [String(s._id), s])
  );
  const decoratedUpcoming = await decorateSessions(tenantId, upcoming);
  return {
    upcoming: decoratedUpcoming.map((s) => learnerView(s)),
    attended: records
      .filter((r) => sessionById.has(String(r.sessionId)))
      .map((r) => learnerView(sessionById.get(String(r.sessionId)), r.status)),
  };
}
