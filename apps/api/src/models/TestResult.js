import mongoose from 'mongoose';
import { tenantScopePlugin } from './plugins/tenantScope.js';

// One learner's result in one Test. `absent` is explicit and never a zero: an absent row has
// no marks and a null total. Re-entry upserts on {tenantId, testId, studentId} (EH5).
const testResultSchema = new mongoose.Schema(
  {
    tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: true },
    testId: { type: mongoose.Schema.Types.ObjectId, ref: 'Test', required: true },
    studentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Student', required: true },
    sectionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Section', required: true },
    absent: { type: Boolean, default: false },
    marks: {
      type: [
        new mongoose.Schema(
          { sectionKey: { type: String, required: true }, marks: { type: Number, required: true } },
          { _id: false }
        ),
      ],
      default: [],
    },
    total: { type: Number, default: null },
    remark: { type: String, trim: true, maxlength: 300 },
    enteredBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

testResultSchema.plugin(tenantScopePlugin);
testResultSchema.index({ tenantId: 1, testId: 1, studentId: 1 }, { unique: true });
testResultSchema.index({ tenantId: 1, studentId: 1, testId: 1 });

export const TestResult = mongoose.model('TestResult', testResultSchema);
