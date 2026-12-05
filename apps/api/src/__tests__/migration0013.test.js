import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { Tenant } from '../models/Tenant.js';
import { Class } from '../models/Class.js';
import { Section } from '../models/Section.js';
import { Student } from '../models/Student.js';
import { Enrollment } from '../models/Enrollment.js';
import { AcademicYear } from '../models/AcademicYear.js';
import { Term } from '../models/Term.js';
import { up as collapseCoachingBatches } from '../migrations/0013-coaching-one-tier-batches.js';

let mongod;
const BYPASS = { _bypassTenantScope: true };

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

afterEach(async () => {
  await Promise.all(
    [Tenant, Class, Section, Student, Enrollment, AcademicYear, Term].map((m) =>
      m.deleteMany({}, BYPASS)
    )
  );
});

const tenantOf = (orgType, subdomain) => Tenant.create({ name: subdomain, subdomain, orgType });
const classOf = (tenantId, name, extra = {}) => Class.create({ tenantId, name, ...extra });
const sectionOf = (tenantId, classId, name) => Section.create({ tenantId, classId, name });
const classesOf = (tenantId) => Class.find({ tenantId }).sort({ name: 1 }).lean();

test('a class with several sections becomes one batch per section, keeping section ids and enrolments', async () => {
  const t = await tenantOf('coaching_tuition_center', 'm13-a');
  const cls = await classOf(t._id, 'Class 10', { capacity: 30, mode: 'offline', target: 'Boards' });
  const a = await sectionOf(t._id, cls._id, 'A');
  const b = await sectionOf(t._id, cls._id, 'B');
  const s1 = await Student.create({
    tenantId: t._id,
    admissionNo: '1',
    firstName: 'A',
    lastName: 'A',
  });
  const s2 = await Student.create({
    tenantId: t._id,
    admissionNo: '2',
    firstName: 'B',
    lastName: 'B',
  });
  await Enrollment.create({ tenantId: t._id, studentId: s1._id, sectionId: a._id });
  await Enrollment.create({ tenantId: t._id, studentId: s2._id, sectionId: b._id });

  await collapseCoachingBatches();

  const classes = await classesOf(t._id);
  expect(classes.map((c) => c.name)).toEqual(['Class 10 - A', 'Class 10 - B']);
  // Both keep the original class's attributes.
  for (const c of classes)
    expect(c).toMatchObject({ capacity: 30, mode: 'offline', target: 'Boards' });

  const sections = await Section.find({ tenantId: t._id }).lean();
  expect(sections).toHaveLength(2);
  const byId = Object.fromEntries(sections.map((s) => [String(s._id), s]));
  const classOfSection = (sec) =>
    classes.find((c) => String(c._id) === String(byId[String(sec._id)].classId));
  expect(classOfSection(a).name).toBe('Class 10 - A');
  expect(classOfSection(b).name).toBe('Class 10 - B');
  // The mirror: each section is named like its batch.
  for (const c of classes) {
    expect(sections.filter((s) => String(s.classId) === String(c._id)).map((s) => s.name)).toEqual([
      c.name,
    ]);
  }

  // Enrolments never moved: same section ids, still active.
  const rows = await Enrollment.find({ tenantId: t._id }).lean();
  expect(rows).toHaveLength(2);
  expect(rows.every((r) => r.status === 'active')).toBe(true);
  expect(rows.map((r) => String(r.sectionId)).sort()).toEqual(
    [String(a._id), String(b._id)].sort()
  );
});

test('a class with one section keeps its name and the section mirrors it', async () => {
  const t = await tenantOf('coaching_tuition_center', 'm13-b');
  const cls = await classOf(t._id, 'NEET 2027');
  const sec = await sectionOf(t._id, cls._id, 'A');

  await collapseCoachingBatches();

  expect((await classesOf(t._id)).map((c) => c.name)).toEqual(['NEET 2027']);
  const after = await Section.findOne({ _id: sec._id, tenantId: t._id }).lean();
  expect(after).toMatchObject({ name: 'NEET 2027' });
  expect(String(after.classId)).toBe(String(cls._id));
});

test('a class with no section is given one', async () => {
  const t = await tenantOf('coaching_tuition_center', 'm13-c');
  const cls = await classOf(t._id, 'Empty');
  await collapseCoachingBatches();
  const sections = await Section.find({ tenantId: t._id, classId: cls._id }).lean();
  expect(sections.map((s) => s.name)).toEqual(['Empty']);
});

test('the Ongoing year and term are backfilled', async () => {
  const t = await tenantOf('coaching_tuition_center', 'm13-d');
  await collapseCoachingBatches();
  const years = await AcademicYear.find({ tenantId: t._id }).lean();
  expect(years).toHaveLength(1);
  expect(years[0]).toMatchObject({ name: 'Ongoing', isActive: true });
  const terms = await Term.find({ tenantId: t._id }).lean();
  expect(terms).toHaveLength(1);
  expect(String(terms[0].academicYearId)).toBe(String(years[0]._id));
});

test('an owner-made year is kept; it only gets a term when it has none', async () => {
  const t = await tenantOf('coaching_tuition_center', 'm13-e');
  const year = await AcademicYear.create({
    tenantId: t._id,
    name: '2026-27',
    startDate: new Date('2026-04-01'),
    endDate: new Date('2027-03-31'),
    isActive: true,
  });
  await collapseCoachingBatches();
  expect((await AcademicYear.find({ tenantId: t._id }).lean()).map((y) => y.name)).toEqual([
    '2026-27',
  ]);
  const terms = await Term.find({ tenantId: t._id }).lean();
  expect(terms).toHaveLength(1);
  expect(String(terms[0].academicYearId)).toBe(String(year._id));

  // A term the owner made is left alone.
  await Term.deleteMany({}, BYPASS);
  await Term.create({
    tenantId: t._id,
    academicYearId: year._id,
    name: 'Term 1',
    startDate: year.startDate,
    endDate: year.endDate,
  });
  await collapseCoachingBatches();
  expect((await Term.find({ tenantId: t._id }).lean()).map((x) => x.name)).toEqual(['Term 1']);
});

test('a second run changes nothing', async () => {
  const t = await tenantOf('coaching_tuition_center', 'm13-f');
  const cls = await classOf(t._id, 'Class 9');
  await sectionOf(t._id, cls._id, 'A');
  await sectionOf(t._id, cls._id, 'B');
  await collapseCoachingBatches();
  const snapshot = async () =>
    JSON.stringify([
      await Class.find({ tenantId: t._id }).sort({ _id: 1 }).lean(),
      await Section.find({ tenantId: t._id }).sort({ _id: 1 }).lean(),
      await AcademicYear.find({ tenantId: t._id }).sort({ _id: 1 }).lean(),
      await Term.find({ tenantId: t._id }).sort({ _id: 1 }).lean(),
    ]);
  const first = await snapshot();
  await collapseCoachingBatches();
  expect(await snapshot()).toBe(first);
});

test('other org types are untouched', async () => {
  const school = await tenantOf('school', 'm13-school');
  const study = await tenantOf('study_center', 'm13-study');
  const sc = await classOf(school._id, 'Grade 5');
  await sectionOf(school._id, sc._id, 'A');
  await sectionOf(school._id, sc._id, 'B');
  const tc = await classOf(study._id, 'Batches');
  await sectionOf(study._id, tc._id, 'Morning');
  await sectionOf(study._id, tc._id, 'Evening');

  await collapseCoachingBatches();

  expect(await Class.countDocuments({ tenantId: school._id })).toBe(1);
  expect(await Section.countDocuments({ tenantId: school._id })).toBe(2);
  expect(await Class.countDocuments({ tenantId: study._id })).toBe(1);
  expect(await AcademicYear.countDocuments({ tenantId: school._id })).toBe(0);
  expect(await AcademicYear.countDocuments({ tenantId: study._id })).toBe(0);
  expect(await Term.countDocuments({}, BYPASS)).toBe(0);
});
