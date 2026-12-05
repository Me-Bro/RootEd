import mongoose from 'mongoose';
import { tenantScopePlugin } from './plugins/tenantScope.js';

// One test of a coaching/tuition batch's test series. Marks live in TestResult, one row per
// learner. Final marks are stored per section; negativeMarking only feeds the entry grid's
// helper that turns "correct/wrong" counts into marks. Draft until published
// (POST /academic/tests/:id/publish): learners never see a draft.
const testSectionSchema = new mongoose.Schema(
  {
    key: { type: String, required: true },
    name: { type: String, required: true, trim: true },
    subjectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Subject' },
    maxMarks: { type: Number, required: true, min: 0 },
  },
  { _id: false }
);

const testSchema = new mongoose.Schema(
  {
    tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: true },
    sectionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Section', required: true },
    title: { type: String, required: true, trim: true, maxlength: 120 },
    // The centre-calendar day as UTC midnight (utils/dayKey.js).
    date: { type: Date, required: true },
    status: { type: String, enum: ['draft', 'published'], default: 'draft' },
    sections: { type: [testSectionSchema], default: [] },
    negativeMarking: {
      enabled: { type: Boolean, default: false },
      perWrong: { type: Number, default: 0, min: 0 },
      perCorrect: { type: Number, default: 1, min: 0 },
    },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    publishedAt: { type: Date },
    publishedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

testSchema.plugin(tenantScopePlugin);
testSchema.index({ tenantId: 1, sectionId: 1, date: -1 });
testSchema.index({ tenantId: 1, status: 1, date: -1 });

export const Test = mongoose.model('Test', testSchema);
