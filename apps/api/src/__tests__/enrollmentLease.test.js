// The batch enrolment lease is released only by its holder (TICKET-012 follow-up).

const { MongoMemoryServer } = await import('mongodb-memory-server');
const { default: mongoose } = await import('mongoose');
const { Tenant } = await import('../models/Tenant.js');
const { Class } = await import('../models/Class.js');
const { Section } = await import('../models/Section.js');
const { withBatchRoom } = await import('../services/enrollment.service.js');

let mongod;
let tenantId;
let section;
let classId;

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  const tenant = await Tenant.create({
    name: 'lease',
    subdomain: 'lease',
    orgType: 'coaching_tuition_center',
  });
  tenantId = tenant._id;
  const cls = await Class.create({ tenantId, name: 'Batch', gradeLevel: 1, capacity: 5 });
  classId = cls._id;
  section = await Section.create({ tenantId, classId, name: 'Batch' });
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

const lockOf = () => Class.findById(classId, 'enrolLockUntil enrolLockToken').lean();
const student = () => new mongoose.Types.ObjectId();

describe('withBatchRoom lease', () => {
  test('a normal run takes the lease and clears it', async () => {
    let during;
    await withBatchRoom(tenantId, section._id, student(), {}, async () => {
      during = await lockOf();
    });
    expect(during.enrolLockUntil).toBeTruthy();
    expect(during.enrolLockToken).toBeTruthy();
    const after = await lockOf();
    expect(after.enrolLockUntil).toBeUndefined();
    expect(after.enrolLockToken).toBeUndefined();
  });

  test('a late release by an expired holder does not clear the new holder', async () => {
    let tokenB;
    let finishB;
    const gateB = new Promise((resolve) => {
      finishB = resolve;
    });
    let bRunning;
    const bStarted = new Promise((resolve) => {
      bRunning = resolve;
    });
    let bDone;

    await withBatchRoom(tenantId, section._id, student(), {}, async () => {
      // A's write outlives its lease: the lease lapses and B takes it over.
      await Class.updateOne({ _id: classId, tenantId }, { $set: { enrolLockUntil: new Date(0) } });
      bDone = withBatchRoom(tenantId, section._id, student(), {}, async () => {
        tokenB = (await lockOf()).enrolLockToken;
        bRunning();
        await gateB;
      });
      await bStarted;
    });
    // A has now released. B still holds the lease.
    const held = await lockOf();
    expect(held.enrolLockToken).toBe(tokenB);
    expect(held.enrolLockUntil).toBeTruthy();

    finishB();
    await bDone;
    expect((await lockOf()).enrolLockToken).toBeUndefined();
  });

  test('a run past capacity still fails with 409 and frees the lease', async () => {
    await Class.updateOne({ _id: classId, tenantId }, { $set: { capacity: 1 } });
    const { Enrollment } = await import('../models/Enrollment.js');
    const { Student } = await import('../models/Student.js');
    const s = await Student.create({
      tenantId,
      admissionNo: 'L-1',
      firstName: 'L',
      lastName: '1',
      sectionId: section._id,
    });
    await Enrollment.create({ tenantId, studentId: s._id, sectionId: section._id });
    await expect(
      withBatchRoom(tenantId, section._id, student(), {}, async () => 'x')
    ).rejects.toMatchObject({ status: 409 });
    expect((await lockOf()).enrolLockToken).toBeUndefined();
  });
});
