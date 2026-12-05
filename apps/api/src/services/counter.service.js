import { Counter } from '../models/Counter.js';
import { Student } from '../models/Student.js';
import { StaffMember } from '../models/StaffMember.js';

export async function getNextSequence(tenantId, key) {
  const doc = await Counter.findOneAndUpdate(
    { tenantId, key },
    { $inc: { seq: 1 } },
    { upsert: true, new: true }
  );
  return doc.seq;
}

const ADMISSION_KEY = 'admission';
const EMPLOYEE_KEY = 'employee';

// The next plain number that nobody holds. Numbers typed by hand (any string)
// may already occupy the counter's next value, so taken ones are skipped.
// Consumes the counter.
async function allocate(tenantId, key, isTaken) {
  for (;;) {
    const candidate = String(await getNextSequence(tenantId, key));
    if (!(await isTaken(candidate))) return candidate;
  }
}

// What allocate would hand out now, without consuming it.
async function peek(tenantId, key, isTaken) {
  const doc = await Counter.findOne({ tenantId, key }).lean();
  let seq = (doc?.seq ?? 0) + 1;
  while (await isTaken(String(seq))) seq += 1;
  return String(seq);
}

const admissionTaken = (tenantId) => (admissionNo) => Student.exists({ tenantId, admissionNo });
const employeeTaken = (tenantId) => (employeeId) => StaffMember.exists({ tenantId, employeeId });

export const allocateAdmissionNo = (tenantId) =>
  allocate(tenantId, ADMISSION_KEY, admissionTaken(tenantId));
export const peekAdmissionNo = (tenantId) =>
  peek(tenantId, ADMISSION_KEY, admissionTaken(tenantId));

export const allocateEmployeeId = (tenantId) =>
  allocate(tenantId, EMPLOYEE_KEY, employeeTaken(tenantId));
export const peekEmployeeId = (tenantId) => peek(tenantId, EMPLOYEE_KEY, employeeTaken(tenantId));

// Creates the student, drawing the next free admission number when `autoNumber`.
export async function createStudentNumbered(tenantId, fields, autoNumber) {
  for (let attempt = 0; ; attempt++) {
    if (autoNumber) fields.admissionNo = await allocateAdmissionNo(tenantId);
    try {
      return await Student.create({ tenantId, ...fields });
    } catch (err) {
      // Two desks taking the same number at once: the unique index decides and
      // the loser draws the next one. A typed number is a real conflict.
      const onAdmissionNo = err.code === 11000 && err.keyPattern?.admissionNo;
      if (!(autoNumber && onAdmissionNo && attempt < 5)) throw err;
    }
  }
}
