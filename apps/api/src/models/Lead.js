import mongoose from 'mongoose';
import { LEAD_SOURCES, LEAD_STAGES } from '@rooted/shared/schemas';
import { tenantScopePlugin } from './plugins/tenantScope.js';

// An enquiry at a coaching or tuition center, followed up until it is admitted or lost
// (TICKET-012 phase 6). Tenant-scoped, unlike the platform-level CollegeEnquiry.
const noteSchema = new mongoose.Schema(
  {
    text: { type: String, required: true, trim: true, maxlength: 1000 },
    // 'note' is what staff wrote; 'system' is what the funnel recorded (stage, demo, admit).
    kind: { type: String, enum: ['note', 'system'], default: 'note' },
    by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    at: { type: Date, default: Date.now },
  },
  { _id: false }
);

const leadSchema = new mongoose.Schema(
  {
    tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: true },
    name: { type: String, required: true, trim: true, maxlength: 100 },
    // Ten digits, normalised like a walk-in's (indianMobileSchema). Personal data: cleared by
    // POST /leads/:id/erase-contact.
    phone: { type: String, trim: true },
    parentName: { type: String, trim: true, maxlength: 100 },
    source: { type: String, enum: LEAD_SOURCES, default: 'other' },
    interest: { type: String, trim: true, maxlength: 300 },
    // The Class (batch) the enquiry is about; its one Section is what an enrolment uses.
    batchId: { type: mongoose.Schema.Types.ObjectId, ref: 'Class' },
    stage: { type: String, enum: LEAD_STAGES, default: 'new' },
    // True while the lead is being worked (not admitted, not lost). The partial unique index
    // below is what makes "one open lead per phone" hold under a race.
    isOpen: { type: Boolean, default: true },
    // A centre-calendar day as UTC midnight (utils/dayKey.js).
    nextFollowUpAt: { type: Date },
    assignedTo: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    lostReason: { type: String, trim: true, maxlength: 300 },
    // The open stage a lost lead was lost from, for the funnel report.
    lostFromStage: { type: String, enum: LEAD_STAGES },
    // Append-only: there is no route that edits or removes an entry.
    notes: { type: [noteSchema], default: [] },
    studentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Student' },
    demoSessionId: { type: mongoose.Schema.Types.ObjectId, ref: 'ClassSession' },
    admittedAt: { type: Date },
    // Held for the length of one admit, so two requests cannot both create the student. It
    // expires on its own, so a crashed request cannot wedge a lead.
    admitLockUntil: { type: Date },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

leadSchema.plugin(tenantScopePlugin);
leadSchema.index({ tenantId: 1, phone: 1 });
leadSchema.index({ tenantId: 1, stage: 1, nextFollowUpAt: 1 });
// One open lead per phone: two desks adding the same enquiry at once cannot both succeed.
leadSchema.index(
  { tenantId: 1, phone: 1, isOpen: 1 },
  { unique: true, partialFilterExpression: { isOpen: true, phone: { $type: 'string' } } }
);
// One lead per student: the admit is idempotent on it.
leadSchema.index(
  { tenantId: 1, studentId: 1 },
  { unique: true, partialFilterExpression: { studentId: { $type: 'objectId' } } }
);

export const Lead = mongoose.model('Lead', leadSchema);
