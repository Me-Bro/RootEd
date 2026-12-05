import mongoose from 'mongoose';
import { tenantScopePlugin } from './plugins/tenantScope.js';

const attendanceRecordSchema = new mongoose.Schema(
  {
    tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: true },
    date: { type: Date, required: true },
    entityType: { type: String, enum: ['student', 'staff'], required: true },
    entityId: { type: mongoose.Schema.Types.ObjectId, required: true },
    sectionId: { type: mongoose.Schema.Types.ObjectId },
    subjectId: { type: mongoose.Schema.Types.ObjectId },
    // The class session (a dated lecture) this record belongs to. Set only by the coaching
    // session attendance write; absent for schools, staff and study centers.
    sessionId: { type: mongoose.Schema.Types.ObjectId, ref: 'ClassSession' },
    status: { type: String, enum: ['present', 'absent', 'late', 'excused'], required: true },
    markedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    note: { type: String },
  },
  { timestamps: true }
);

attendanceRecordSchema.plugin(tenantScopePlugin);
// subjectId included so each period/subject gets its own record per day —
// absent/null subjectId (staff attendance, or no period selected) still
// collapses to one record per day since null is a single index value.
// sessionId widens the key so two lectures of one subject on one day each hold their own
// record (TICKET-012). A missing sessionId indexes as null, so every record written
// without one is keyed exactly as before. This index replaces the one without sessionId,
// and Mongo will not redefine an index in place: run scripts/migrate-sync-indexes.js
// BEFORE deploying code that writes sessionId.
attendanceRecordSchema.index(
  { tenantId: 1, date: 1, entityType: 1, entityId: 1, subjectId: 1, sessionId: 1 },
  { unique: true }
);
attendanceRecordSchema.index({ tenantId: 1, sectionId: 1, date: 1 });
// A session's roll, and a learner's per-lecture history.
attendanceRecordSchema.index(
  { tenantId: 1, sessionId: 1 },
  { partialFilterExpression: { sessionId: { $type: 'objectId' } } }
);

export const AttendanceRecord = mongoose.model('AttendanceRecord', attendanceRecordSchema);
