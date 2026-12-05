import mongoose from 'mongoose';
import { tenantScopePlugin } from './plugins/tenantScope.js';

// The plan of one coaching exit refund, stored BEFORE any money moves (TICKET-012 follow-up).
// The refund is several ledger writes (refund each payment, re-record the retained part), and
// a failure part-way must not be recomputed from the smaller paid amount a retry would then
// see. So the payments to refund and the retained payment (with its _id, made up front) are
// written here first; every step is then safe to repeat, and a retry finishes the same plan.
// One row per enrolment, so a double submit can never own two plans.
const exitRefundSchema = new mongoose.Schema(
  {
    tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: true },
    enrollmentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Enrollment', required: true },
    studentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Student', required: true },
    exitDay: { type: String, required: true },
    reason: { type: String },
    actorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    plan: {
      refundPaymentIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'FeePayment' }],
      retained: {
        type: new mongoose.Schema(
          {
            fromPaymentId: { type: mongoose.Schema.Types.ObjectId, ref: 'FeePayment' },
            amount: { type: Number },
            paymentId: { type: mongoose.Schema.Types.ObjectId, ref: 'FeePayment' },
          },
          { _id: false }
        ),
        default: undefined,
      },
    },
    // The preview figures (paid, consumed, refundable ...) the confirm response and its audit
    // entry report, kept so a resumed confirm answers exactly like a clean one.
    summary: { type: mongoose.Schema.Types.Mixed },
    status: { type: String, enum: ['pending', 'done'], default: 'pending' },
  },
  { timestamps: true }
);

exitRefundSchema.plugin(tenantScopePlugin);
exitRefundSchema.index({ tenantId: 1, enrollmentId: 1 }, { unique: true });
// The resume lookup: a learner's open plan.
exitRefundSchema.index({ tenantId: 1, studentId: 1, status: 1 });

export const ExitRefund = mongoose.model('ExitRefund', exitRefundSchema);
