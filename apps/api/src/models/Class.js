import mongoose from 'mongoose';
import { tenantScopePlugin } from './plugins/tenantScope.js';

const classSchema = new mongoose.Schema(
  {
    tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: true },
    name: { type: String, required: true },
    gradeLevel: { type: Number },
    // HH:mm hours of a study center's batch, which is its shift (Morning, Evening). Labels
    // only: the seat map and the learner's page show them, nothing enforces them. The
    // batch's one Section mirrors them (see services/batch.service.js).
    startTime: { type: String, match: /^([01]\d|2[0-3]):[0-5]\d$/ },
    endTime: { type: String, match: /^([01]\d|2[0-3]):[0-5]\d$/ },
    // Coaching and tuition batches (services/batch.service.js). Status (upcoming, running,
    // completed) is derived from the dates and never stored. Dates are UTC midnight.
    startDate: { type: Date },
    endDate: { type: Date },
    // Active enrolments allowed; unset means no limit (services/enrollment.service.js).
    capacity: { type: Number, min: 1 },
    mode: { type: String, enum: ['offline', 'online', 'hybrid'] },
    // Free text: the exam, board or class the batch prepares for.
    target: { type: String, trim: true, maxlength: 120 },
    // Held for a moment while an enrolment checks and takes the last seat; see
    // enrollment.service.js. Never read by anything else.
    enrolLockUntil: { type: Date },
    // Who holds the lease: only that holder may release it, so a holder whose write outlived
    // the lease cannot clear the lock of whoever took it over.
    enrolLockToken: { type: String },
  },
  { timestamps: true }
);

classSchema.plugin(tenantScopePlugin);
classSchema.index({ tenantId: 1, name: 1 }, { unique: true });

export const Class = mongoose.model('Class', classSchema);
