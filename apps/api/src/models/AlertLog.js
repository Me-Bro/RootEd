import mongoose from 'mongoose';
import { tenantScopePlugin } from './plugins/tenantScope.js';

// One row per parent alert already claimed (TICKET-012 phase 5): the unique key is the dedupe,
// so an absence saved twice, a test published twice or a retried job alerts once. Database
// backed on purpose: it survives a Redis flush and needs no Redis to test. It holds a key and
// a learner id, never contact details or message text. Fee reminders keep their own Redis key.
const alertLogSchema = new mongoose.Schema(
  {
    tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: true },
    key: { type: String, required: true },
    kind: { type: String, required: true },
    studentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Student' },
  },
  { timestamps: { createdAt: 'at', updatedAt: false } }
);

alertLogSchema.plugin(tenantScopePlugin);
alertLogSchema.index({ tenantId: 1, key: 1 }, { unique: true });
// A key only has to outlive the event it names (the longest is a monthly note).
alertLogSchema.index({ at: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 400 });

export const AlertLog = mongoose.model('AlertLog', alertLogSchema);
