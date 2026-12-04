// V6 / R22: AttendanceRecord's unique index widens to include sessionId. The riskiest change
// of the ticket: schools, staff attendance and study centers never set sessionId, so the new
// key must treat them exactly as the old one did. Real mongod (memory server), real indexes.
import { jest } from '@jest/globals';

jest.unstable_mockModule('../services/audit.service.js', () => ({
  auditLog: jest.fn().mockResolvedValue(undefined),
  processAuditLog: jest.fn(),
}));

const { MongoMemoryServer } = await import('mongodb-memory-server');
const { default: mongoose } = await import('mongoose');
const { AttendanceRecord } = await import('../models/AttendanceRecord.js');
const { collectIndexDrift } = await import('../utils/indexDrift.js');

const OLD_KEY = { tenantId: 1, date: 1, entityType: 1, entityId: 1, subjectId: 1 };
const NEW_KEY = { ...OLD_KEY, sessionId: 1 };

let mongod;
const oid = () => new mongoose.Types.ObjectId();
const tenantId = oid();
const entityId = oid();
const subjectId = oid();
const markedBy = oid();
const date = new Date('2026-05-11');
const base = (o = {}) => ({
  tenantId,
  date,
  entityType: 'student',
  entityId,
  subjectId,
  status: 'present',
  markedBy,
  ...o,
});

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri(), { autoIndex: false });
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});
beforeEach(async () => {
  await AttendanceRecord.collection.drop().catch(() => {});
  await AttendanceRecord.createCollection();
});

const uniqueKeys = async () =>
  (await AttendanceRecord.collection.indexes()).filter((i) => i.unique).map((i) => i.key);

describe('the declared indexes', () => {
  test('the model declares the widened unique key and no longer the old one', () => {
    const declared = AttendanceRecord.schema.indexes().map(([key, opts]) => ({ key, opts }));
    const unique = declared.filter((d) => d.opts?.unique).map((d) => d.key);
    expect(unique).toEqual([NEW_KEY]);
  });
  test('the new unique key starts with tenantId', () => {
    expect(Object.keys(NEW_KEY)[0]).toBe('tenantId');
  });
});

describe('drift on a database that still has the old index', () => {
  test('is reported, then cleared by syncIndexes, and nothing else drifts', async () => {
    await AttendanceRecord.collection.createIndex(OLD_KEY, { unique: true });
    await AttendanceRecord.collection.createIndex({ tenantId: 1, sectionId: 1, date: 1 });
    const before = await collectIndexDrift({ only: ['AttendanceRecord'] });
    expect(before).toHaveLength(1);
    expect(before[0].toDrop).toContain('tenantId_1_date_1_entityType_1_entityId_1_subjectId_1');
    expect(before[0].toCreate.map((ix) => Object.keys(ix))).toContainEqual(
      expect.arrayContaining(['sessionId'])
    );

    await AttendanceRecord.syncIndexes();
    expect(await collectIndexDrift({ only: ['AttendanceRecord'] })).toEqual([]);
    expect(await uniqueKeys()).toEqual([NEW_KEY]);
  });

  test('existing rows (no sessionId at all) survive the sync untouched', async () => {
    await AttendanceRecord.collection.createIndex(OLD_KEY, { unique: true });
    await AttendanceRecord.collection.insertOne(base());
    await AttendanceRecord.syncIndexes();
    expect(await AttendanceRecord.countDocuments({ tenantId })).toBe(1);
  });
});

describe('with the new index, a null sessionId behaves exactly like the old key', () => {
  beforeEach(async () => {
    await AttendanceRecord.syncIndexes();
  });

  test('a second record for the same day, learner and subject is a duplicate', async () => {
    await AttendanceRecord.create(base());
    await expect(AttendanceRecord.create(base())).rejects.toMatchObject({ code: 11000 });
  });

  test('a missing sessionId and an explicit null collide with each other', async () => {
    await AttendanceRecord.collection.insertOne(base());
    await expect(
      AttendanceRecord.collection.insertOne(base({ sessionId: null }))
    ).rejects.toMatchObject({ code: 11000 });
  });

  test('staff-style records (no subject) still collapse to one per day', async () => {
    const staff = base({ entityType: 'staff', subjectId: undefined });
    await AttendanceRecord.create(staff);
    await expect(AttendanceRecord.create(staff)).rejects.toMatchObject({ code: 11000 });
  });

  test('a different subject on the same day is a different record, as before', async () => {
    await AttendanceRecord.create(base());
    await AttendanceRecord.create(base({ subjectId: oid() }));
    expect(await AttendanceRecord.countDocuments({ tenantId })).toBe(2);
  });

  test('an upsert keyed without sessionId behaves as before (one document)', async () => {
    const op = {
      updateOne: {
        filter: { tenantId, date, entityType: 'student', entityId, subjectId },
        update: { $set: { status: 'present', markedBy } },
        upsert: true,
      },
    };
    await AttendanceRecord.bulkWrite([op]);
    await AttendanceRecord.bulkWrite([
      { updateOne: { ...op.updateOne, update: { $set: { status: 'absent', markedBy } } } },
    ]);
    const rows = await AttendanceRecord.find({ tenantId }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('absent');
  });

  test('two lectures of one subject on one day each keep their own record (AC9)', async () => {
    await AttendanceRecord.create(base({ sessionId: oid() }));
    await AttendanceRecord.create(base({ sessionId: oid(), status: 'absent' }));
    expect(await AttendanceRecord.countDocuments({ tenantId })).toBe(2);
  });

  test('the same learner twice in one session is still a duplicate', async () => {
    const sessionId = oid();
    await AttendanceRecord.create(base({ sessionId }));
    await expect(AttendanceRecord.create(base({ sessionId }))).rejects.toMatchObject({
      code: 11000,
    });
  });
});

describe('deploy order: the old index blocks sessionId writes, so sync before the new code', () => {
  test('with only the old index, a second lecture the same day is rejected', async () => {
    await AttendanceRecord.collection.createIndex(OLD_KEY, { unique: true });
    await AttendanceRecord.collection.insertOne(base({ sessionId: oid() }));
    await expect(
      AttendanceRecord.collection.insertOne(base({ sessionId: oid() }))
    ).rejects.toMatchObject({ code: 11000 });
  });

  test('old code keeps working while both indexes exist (new index created first)', async () => {
    await AttendanceRecord.collection.createIndex(OLD_KEY, { unique: true });
    await AttendanceRecord.collection.createIndex(NEW_KEY, { unique: true });
    await AttendanceRecord.collection.insertOne(base());
    await expect(AttendanceRecord.collection.insertOne(base())).rejects.toMatchObject({
      code: 11000,
    });
  });
});
