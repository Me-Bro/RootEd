import mongoose from 'mongoose';
import { tenantScopePlugin } from './plugins/tenantScope.js';

// One dated lecture of a coaching/tuition batch. Generated from the weekly Timetable
// (services/classSession.service.js) or added one-off (a demo or a makeup class).
// `date` is the centre-calendar day as UTC midnight (utils/dayKey.js).
const classSessionSchema = new mongoose.Schema(
  {
    tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: true },
    sectionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Section', required: true },
    subjectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Subject', required: true },
    teacherId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    date: { type: Date, required: true },
    startTime: { type: String, required: true },
    endTime: { type: String, required: true },
    topic: { type: String, trim: true, maxlength: 200 },
    kind: { type: String, enum: ['regular', 'demo', 'makeup'], default: 'regular' },
    // scheduled -> held (saving its attendance) | cancelled. Never goes back.
    status: { type: String, enum: ['scheduled', 'held', 'cancelled'], default: 'scheduled' },
    timetableId: { type: mongoose.Schema.Types.ObjectId, ref: 'Timetable' },
    room: { type: String, trim: true },
    mode: { type: String, enum: ['offline', 'online', 'hybrid'] },
    cancelReason: { type: String, trim: true, maxlength: 300 },
    cancelledAt: { type: Date },
    cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    heldAt: { type: Date },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

classSessionSchema.plugin(tenantScopePlugin);
// The key generation upserts on, so a rerun creates nothing (EH2).
classSessionSchema.index(
  { tenantId: 1, sectionId: 1, subjectId: 1, date: 1, startTime: 1 },
  { unique: true }
);
classSessionSchema.index({ tenantId: 1, date: 1 });
classSessionSchema.index({ tenantId: 1, teacherId: 1, date: 1 });

export const ClassSession = mongoose.model('ClassSession', classSessionSchema);
