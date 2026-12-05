// The exit refund survives a partial failure: the plan is stored first, a retry finishes the
// same plan, and nothing is recomputed from the smaller paid amount (TICKET-012 follow-up).
import { jest } from '@jest/globals';

jest.unstable_mockModule('../config/redis.js', () => ({
  redis: { get: jest.fn(async () => null), set: jest.fn(async () => 'OK'), del: jest.fn() },
  connectRedis: jest.fn(async () => {}),
}));

const { MongoMemoryServer } = await import('mongodb-memory-server');
const { default: mongoose } = await import('mongoose');
const { Tenant } = await import('../models/Tenant.js');
const { Student } = await import('../models/Student.js');
const { AcademicYear } = await import('../models/AcademicYear.js');
const { Class } = await import('../models/Class.js');
const { Section } = await import('../models/Section.js');
const { Enrollment } = await import('../models/Enrollment.js');
const { FeeStructure } = await import('../models/FeeStructure.js');
const { FeeAssignment } = await import('../models/FeeAssignment.js');
const { FeePayment } = await import('../models/FeePayment.js');
const { ExitRefund } = await import('../models/ExitRefund.js');
const { applyExitRefund } = await import('../services/exitRefund.service.js');
const { applyAssignmentMutation } = await import('../services/fee.service.js');

let mongod;
let tenant;
let year;
let n = 0;
const date = (s) => new Date(`${s}T00:00:00Z`);
const ACTOR = new mongoose.Types.ObjectId();

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  await Promise.all([Student.syncIndexes(), FeePayment.syncIndexes(), ExitRefund.syncIndexes()]);
  tenant = await Tenant.create({
    name: 'resume',
    subdomain: 'resume',
    orgType: 'coaching_tuition_center',
    settings: { centre: { profile: 'coaching' } },
  });
  year = await AcademicYear.create({
    tenantId: tenant._id,
    name: 'Ongoing',
    startDate: new Date('2026-01-01'),
    endDate: new Date('2036-01-01'),
    isActive: true,
  });
});

afterAll(async () => {
  jest.restoreAllMocks();
  await mongoose.disconnect();
  await mongod.stop();
});

afterEach(() => jest.restoreAllMocks());

// 30000 course over 181 days, three payments of 10000, leaving on day 60: consumed 9945,
// refundable 20055, so all three payments are refunded and 9945 is re-recorded as retained.
async function makeLearner() {
  n += 1;
  const tenantId = tenant._id;
  const cls = await Class.create({
    tenantId,
    name: `B${n}`,
    gradeLevel: 1,
    startDate: date('2026-01-01'),
    endDate: date('2026-06-30'),
  });
  const section = await Section.create({ tenantId, classId: cls._id, name: cls.name });
  const student = await Student.create({
    tenantId,
    admissionNo: `R-${n}`,
    firstName: 'R',
    lastName: `${n}`,
    sectionId: section._id,
  });
  const enrollment = await Enrollment.create({
    tenantId,
    studentId: student._id,
    sectionId: section._id,
  });
  const structure = await FeeStructure.create({
    tenantId,
    name: `Course ${n}`,
    academicYearId: year._id,
    applicableTo: 'student',
    components: [{ label: 'Course', amount: 30000 }],
    installments: [{ label: 'I', amount: 30000, dueDate: date('2026-04-10') }],
  });
  const assignment = await FeeAssignment.create({
    tenantId,
    studentId: student._id,
    feeStructureId: structure._id,
    academicYearId: year._id,
    totalAmount: 30000,
    dueDate: date('2026-04-10'),
    installments: [{ label: 'I', amount: 30000, dueDate: date('2026-04-10') }],
  });
  for (let i = 0; i < 3; i += 1) {
    await FeePayment.create({
      tenantId,
      assignmentId: assignment._id,
      studentId: student._id,
      amount: 10000,
      paymentMethod: 'cash',
      receiptNumber: `RC-${n}-${i}`,
      paymentDate: date(`2026-01-0${i + 1}`),
      collectedBy: ACTOR,
      installmentIndex: 0,
    });
  }
  await applyAssignmentMutation(assignment._id, tenantId);
  return { student, enrollment, assignment };
}

const run = (l, extra = {}) =>
  applyExitRefund({
    tenant: tenant.toObject(),
    studentId: l.student._id,
    exitDay: '2026-03-01',
    reason: 'moved city',
    actorId: ACTOR,
    ...extra,
  });

const live = async (l) =>
  (
    await FeePayment.find({
      tenantId: tenant._id,
      assignmentId: l.assignment._id,
      refunded: { $ne: true },
    }).lean()
  ).reduce((s, p) => s + p.amount, 0);
const countAll = (l) =>
  FeePayment.countDocuments({ tenantId: tenant._id, assignmentId: l.assignment._id });

// Fail the Nth save that marks a payment refunded.
function failRefundSave(nth) {
  const original = FeePayment.prototype.save;
  let seen = 0;
  jest.spyOn(FeePayment.prototype, 'save').mockImplementation(function save(...args) {
    if (this.refunded === true) {
      seen += 1;
      if (seen === nth) return Promise.reject(new Error('db blip'));
    }
    return original.apply(this, args);
  });
}

describe('exit refund resumes after a partial failure', () => {
  test('a failure on payment 2 of 3 leaves a pending plan; the retry finishes it exactly', async () => {
    const l = await makeLearner();
    failRefundSave(2);
    await expect(run(l)).rejects.toThrow(/partly|retry/i);

    const pending = await ExitRefund.findOne({ tenantId: tenant._id, studentId: l.student._id });
    expect(pending.status).toBe('pending');
    const enrol = await Enrollment.findById(l.enrollment._id);
    expect(enrol.status).toBe('dropped');
    expect(await live(l)).toBe(20000); // one payment is already refunded

    jest.restoreAllMocks();
    const out = await run(l);
    expect(out.enrollmentStatus).toBe('dropped');
    expect(out.refunded).toHaveLength(3);
    expect(out.retained.amount).toBe(9945);
    // The same totals as one clean run: paid 30000 minus the refund of 20055.
    expect(await live(l)).toBe(9945);
    expect(await countAll(l)).toBe(4);
    expect((await ExitRefund.findById(pending._id)).status).toBe('done');
  });

  test('a failure on the first payment rolls everything back: enrolment active, no plan', async () => {
    const l = await makeLearner();
    failRefundSave(1);
    await expect(run(l)).rejects.toThrow('db blip');
    expect((await Enrollment.findById(l.enrollment._id)).status).toBe('active');
    expect(
      await ExitRefund.countDocuments({ tenantId: tenant._id, studentId: l.student._id })
    ).toBe(0);
    expect(await live(l)).toBe(30000);

    jest.restoreAllMocks();
    const out = await run(l);
    expect(out.retained.amount).toBe(9945);
    expect(await live(l)).toBe(9945);
  });

  test('a crash after the retained payment was created does not create a second one', async () => {
    const l = await makeLearner();
    const original = ExitRefund.updateOne.bind(ExitRefund);
    let failed = false;
    jest.spyOn(ExitRefund, 'updateOne').mockImplementation((...args) => {
      if (!failed && args[1]?.$set?.status === 'done') {
        failed = true;
        return Promise.reject(new Error('lost the close'));
      }
      return original(...args);
    });
    await expect(run(l)).rejects.toThrow();
    expect(await countAll(l)).toBe(4); // three originals + the retained one

    jest.restoreAllMocks();
    const out = await run(l);
    expect(out.retained.amount).toBe(9945);
    expect(await countAll(l)).toBe(4);
    expect(await live(l)).toBe(9945);
  });

  test('two concurrent submits refund once', async () => {
    const l = await makeLearner();
    const results = await Promise.allSettled([run(l), run(l)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected');
    expect(rejected.reason.statusCode ?? rejected.reason.status).toBe(409);
    expect(await live(l)).toBe(9945);
    expect(await countAll(l)).toBe(4);
  });

  test('a finished refund cannot be applied again', async () => {
    const l = await makeLearner();
    await run(l);
    await expect(run(l)).rejects.toMatchObject({ message: /already/i });
    expect(await live(l)).toBe(9945);
  });

  test("another tenant's scoped query cannot see the plan", async () => {
    const l = await makeLearner();
    failRefundSave(2);
    await expect(run(l)).rejects.toThrow();
    const other = new mongoose.Types.ObjectId();
    expect(await ExitRefund.countDocuments({ tenantId: other, studentId: l.student._id })).toBe(0);
  });
});
